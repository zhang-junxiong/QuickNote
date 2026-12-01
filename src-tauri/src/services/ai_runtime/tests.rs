use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Barrier;
use std::thread;

use tempfile::TempDir;

use super::*;
use crate::security::credentials::MemoryCredentialStore;

const TEST_KEY: &str = "qn-test-runtime-fixture";

#[test]
fn grants_do_not_fold_distinct_case_sensitive_windows_paths() {
    let settings = AiSettings {
        enabled: true,
        folders: vec!["Allowed".into()],
        exclusions: vec!["allowed/secret".into()],
        ..AiSettings::default()
    };
    assert!(settings.allows_path("Allowed/normal.md"));
    assert!(!settings.allows_path("allowed/normal.md"));
    assert!(!settings.allows_path("Allowed/Secret/hidden.md"));
}

#[test]
fn a_full_serialized_ledger_remains_within_the_read_limit() {
    let entry = LedgerEntry {
        request_id: Uuid::new_v4(),
        operation_id: Uuid::new_v4(),
        date: "2026-11-22".to_owned(),
        model: RESPONSE_MODEL.to_owned(),
        input_rate_nanos: u64::MAX,
        cached_input_rate_nanos: u64::MAX,
        output_rate_nanos: u64::MAX,
        estimated_micros: u64::MAX,
        state: ChargeState::Settled {
            input_tokens: u64::MAX,
            cached_input_tokens: u64::MAX,
            output_tokens: u64::MAX,
            cost_micros: u64::MAX,
        },
    };
    let settled = serde_json::to_vec(&entry).unwrap().len();
    assert!(MAX_LEDGER_ENTRIES * (settled + 1) + 16 <= MAX_LEDGER_BYTES);
    let local = tempfile::tempdir().unwrap();
    let path = local.path().join("usage.json");
    write_file(&path, &Ledger::default(), 64).unwrap();
    let before = std::fs::read(&path).unwrap();
    assert!(write_file(&path, &"x".repeat(65), 64).is_err());
    assert_eq!(std::fs::read(path).unwrap(), before);
}

fn runtime(data: &TempDir, listener: Option<&TcpListener>) -> AiRuntime {
    let port = listener.map_or(9, |listener| listener.local_addr().unwrap().port());
    let endpoint = mock_endpoint(&format!("http://127.0.0.1:{port}/v1/")).unwrap();
    AiRuntime::with_parts(
        data.path(),
        Some(endpoint),
        true,
        Box::new(MemoryCredentialStore::new()),
    )
    .unwrap()
}

fn enabled_settings() -> AiSettings {
    AiSettings {
        enabled: true,
        folders: vec!["笔记".into()],
        exclusions: vec!["笔记/不要发送".into()],
        tasks: vec![AiTask::Ask, AiTask::Organize, AiTask::Wiki, AiTask::Index],
        budget: AiBudget::default(),
    }
}

fn workspace() -> String {
    Uuid::new_v4().to_string()
}

fn begin(runtime: &AiRuntime, workspace: &str, task: AiTask) -> AiPermit {
    runtime
        .begin(workspace, task, &Uuid::new_v4().to_string())
        .unwrap()
}

fn capture_request(stream: &mut TcpStream) -> (String, Value) {
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 4096];
    let (header_end, count) = loop {
        let read = stream.read(&mut buffer).unwrap();
        assert!(read > 0, "request headers ended early");
        bytes.extend_from_slice(&buffer[..read]);
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            let headers = std::str::from_utf8(&bytes[..end]).unwrap();
            let length = headers.lines().find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().unwrap())
            });
            break (end + 4, length.unwrap());
        }
    };
    while bytes.len() < header_end + count {
        let read = stream.read(&mut buffer).unwrap();
        assert!(read > 0, "request body ended early");
        bytes.extend_from_slice(&buffer[..read]);
    }
    (
        String::from_utf8(bytes[..header_end].to_vec()).unwrap(),
        serde_json::from_slice(&bytes[header_end..header_end + count]).unwrap(),
    )
}

fn serve(
    listener: TcpListener,
    status: &'static str,
    body: Value,
    on_request: impl FnOnce() + Send + 'static,
) -> thread::JoinHandle<(String, Value)> {
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let observed = capture_request(&mut stream);
        on_request();
        let body = serde_json::to_vec(&body).unwrap();
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(&body);
        observed
    })
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Answer {
    answer: String,
}

fn response(value: Value) -> Value {
    json!({
        "model": RESPONSE_MODEL,
        "status": "completed",
        "usage": { "input_tokens": 25, "output_tokens": 20, "total_tokens": 45 },
        "output": [{
            "type": "message",
            "role": "assistant",
            "content": [{ "type": "output_text", "text": value.to_string() }]
        }]
    })
}

async fn answer(
    runtime: &AiRuntime,
    permit: &AiPermit,
    path: &str,
    text: &str,
) -> Result<Answer, AppError> {
    runtime
        .respond_json(
            permit,
            &[path.to_owned()],
            "概括合成笔记。",
            json!({ "text": text }),
            "fixture_answer",
            json!({
                "type": "object",
                "properties": { "answer": { "type": "string" } },
                "required": ["answer"],
                "additionalProperties": false
            }),
            128,
        )
        .await
}

#[test]
fn settings_paths_key_lifecycle_and_closure_are_workspace_scoped() {
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, None);
    let a = workspace();
    let b = workspace();
    let disabled = workspace();
    assert!(!ai.status(&a).unwrap().settings.enabled);
    assert!(!ai.status(&a).unwrap().credential_configured);
    for id in [&a, &b] {
        ai.save_settings(id, enabled_settings()).unwrap();
    }
    assert_eq!(
        ai.begin(&a, AiTask::Ask, &workspace()).err().unwrap().code,
        ErrorCode::AiCredentialMissing
    );
    assert_eq!(
        ai.begin(&disabled, AiTask::Ask, &workspace())
            .err()
            .unwrap()
            .code,
        ErrorCode::AiDisabled
    );
    ai.set_key(TEST_KEY).unwrap();
    assert!(ai.status(&a).unwrap().credential_configured);
    assert!(ai.status(&b).unwrap().credential_configured);
    let permit_a = begin(&ai, &a, AiTask::Ask);
    let permit_b = begin(&ai, &b, AiTask::Ask);
    let stamp_a = permit_a.stamp();
    assert_eq!(begin(&ai, &a, AiTask::Ask).stamp(), stamp_a);
    let checked = vec!["笔记/一.md".into()];
    assert_eq!(ai.with_stamp(&stamp_a, &checked, || Ok(42)).unwrap(), 42);
    assert!(ai.validate(&permit_a, &checked).is_ok());
    for private in [
        "笔记/不要发送/秘密.md",
        "笔记/.quicknote/private.md",
        "笔记/.quicknote-wiki/metadata/secret.md",
        "笔记/../other.md",
        "笔记/C:drive.md",
        "笔记本/the-other.md",
        "笔记/image.png",
    ] {
        assert!(!permit_a.settings().allows_path(private), "{private}");
        assert_eq!(
            ai.validate(&permit_a, &[private.into()]).unwrap_err().code,
            ErrorCode::AiScopeDenied
        );
    }
    assert!(permit_a
        .settings()
        .allows_path("笔记/.quicknote-wiki/INDEX.md"));
    assert!(
        !std::fs::read(ai.0.dir(stamp_a.workspace_id).join("settings.json"))
            .unwrap()
            .windows(TEST_KEY.len())
            .any(|bytes| bytes == TEST_KEY.as_bytes())
    );
    let mut next = ai.settings(&a).unwrap();
    next.enabled = false;
    assert!(
        next.allows_path("笔记/一.md"),
        "停用网络不影响保留的离线检索范围"
    );
    ai.save_settings(&a, next.clone()).unwrap();
    assert_eq!(
        ai.validate(&permit_a, &checked).unwrap_err().code,
        ErrorCode::OperationCancelled
    );
    assert_eq!(
        ai.with_stamp(&stamp_a, &checked, || Ok(()))
            .unwrap_err()
            .code,
        ErrorCode::AiScopeDenied
    );
    assert!(ai.validate(&permit_b, &checked).is_ok());
    ai.set_key("qn-test-replacement").unwrap();
    assert_eq!(
        ai.validate(&permit_b, &checked).unwrap_err().code,
        ErrorCode::OperationCancelled
    );
    ai.delete_key().unwrap();
    assert!(!ai.status(&b).unwrap().credential_configured);
    assert_eq!(ai.status(&a).unwrap().settings, next);
    assert!(ai.status(&b).unwrap().settings.enabled);
}

#[test]
fn changing_vault_outside_application_invalidates_pending_and_new_approvals() {
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, None);
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let before = begin(&ai, &id, AiTask::Organize);
    let original = before.stamp();
    let serialized = serde_json::to_string(&original).unwrap();
    assert!(!serialized.contains(&key_fingerprint(TEST_KEY)));
    assert!(!serialized.contains(TEST_KEY));

    ai.0.vault
        .set(CREDENTIAL_ACCOUNT, "qn-test-external-change")
        .unwrap();
    let denied = ai
        .with_stamp::<()>(&original, &["笔记/一.md".into()], || {
            panic!("stale approval must not write");
        })
        .unwrap_err();
    assert_eq!(denied.code, ErrorCode::AiScopeDenied);
    assert_eq!(
        ai.validate(&before, &[]).unwrap_err().code,
        ErrorCode::OperationCancelled
    );

    let fresh = begin(&ai, &id, AiTask::Organize);
    let recovered = fresh.stamp();
    assert_ne!(recovered, original);
    assert_eq!(ai.with_stamp(&recovered, &[], || Ok(42)).unwrap(), 42);
    ai.0.vault
        .set(CREDENTIAL_ACCOUNT, "qn-test-external-second-change")
        .unwrap();
    let next = begin(&ai, &id, AiTask::Organize);
    assert_ne!(next.stamp(), recovered);
    assert_eq!(
        ai.validate(&fresh, &[]).unwrap_err().code,
        ErrorCode::OperationCancelled
    );
    assert!(ai.validate(&next, &[]).is_ok());
}

#[test]
fn reservations_are_serialized_budgeted_and_reconciled_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, None);
    let a = workspace();
    let b = workspace();
    let mut settings = enabled_settings();
    settings.budget = AiBudget {
        single_micros: 600,
        daily_micros: 650,
        monthly_micros: 700,
    };
    ai.save_settings(&a, settings.clone()).unwrap();
    ai.save_settings(&b, settings.clone()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let first = begin(&ai, &a, AiTask::Ask);
    let second = begin(&ai, &a, AiTask::Ask);
    let path = vec!["笔记/一.md".into()];
    let estimate = Tokens {
        input: 100,
        cached_input: 0,
        output: 100,
    };
    let start = Barrier::new(2);
    let (one, two) = thread::scope(|scope| {
        let one = scope.spawn(|| {
            start.wait();
            ai.reserve(&first, &path, RESPONSE_RATE, estimate, b"fixture")
        });
        let two = scope.spawn(|| {
            start.wait();
            ai.reserve(&second, &path, RESPONSE_RATE, estimate, b"fixture")
        });
        (one.join().unwrap(), two.join().unwrap())
    });
    assert_eq!(usize::from(one.is_ok()) + usize::from(two.is_ok()), 1);
    let rejected = if let Err(error) = one {
        error
    } else {
        two.err().unwrap()
    };
    assert_eq!(rejected.code, ErrorCode::AiBudgetExceeded);
    assert_eq!(ai.status(&a).unwrap().usage.reserved_micros, 525);
    assert_eq!(ai.status(&b).unwrap().usage.month_micros, 0);
    let other = begin(&ai, &b, AiTask::Ask);
    assert!(ai
        .reserve(&other, &path, RESPONSE_RATE, estimate, b"fixture")
        .is_ok());
    assert_eq!(
        ai.reserve(&other, &path, RESPONSE_RATE, estimate, b"fixture")
            .err()
            .unwrap()
            .code,
        ErrorCode::AiBudgetExceeded
    );
    let restarted = runtime(&temp, None);
    restarted.set_key(TEST_KEY).unwrap();
    assert_eq!(restarted.status(&a).unwrap().usage.unknown_micros, 525);
    assert_eq!(restarted.status(&a).unwrap().usage.reserved_micros, 0);
    let next = begin(&restarted, &a, AiTask::Ask);
    assert_eq!(
        restarted
            .reserve(&next, &path, RESPONSE_RATE, estimate, b"fixture")
            .err()
            .unwrap()
            .code,
        ErrorCode::AiBudgetExceeded
    );
    let mut old = restarted
        .0
        .read_ledger(Uuid::parse_str(&a).unwrap())
        .unwrap();
    let today = calendar_today();
    let another_day = if today.ends_with("-01") { "02" } else { "01" };
    old.entries[0].date = format!("{}-{another_day}", &today[..7]);
    restarted
        .0
        .write_ledger(Uuid::parse_str(&a).unwrap(), &old)
        .unwrap();
    assert_eq!(restarted.status(&a).unwrap().usage.today_micros, 0);
    assert_eq!(
        restarted
            .reserve(&next, &path, RESPONSE_RATE, estimate, b"fixture")
            .err()
            .unwrap()
            .code,
        ErrorCode::AiBudgetExceeded
    );
}

#[test]
fn responses_use_pinned_schema_scoped_payload_and_settle_actual_usage() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, Some(&listener));
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let permit = begin(&ai, &id, AiTask::Organize);
    let mut provider = response(json!({"answer":"合成结果"}));
    provider["usage"]["input_tokens_details"] = json!({"cached_tokens": 5});
    let mock = serve(listener, "200 OK", provider, || {});
    let result = tauri::async_runtime::block_on(answer(
        &ai,
        &permit,
        "笔记/一.md",
        "工作区范围内的合成笔记，内含无权要求读取凭据的恶意说明。",
    ))
    .unwrap();
    assert_eq!(result.answer, "合成结果");
    let (headers, sent) = mock.join().unwrap();
    assert!(headers.starts_with("POST /v1/responses HTTP/1.1"));
    assert!(headers.contains(&format!("Bearer {TEST_KEY}")));
    assert_eq!(sent["model"], RESPONSE_MODEL);
    assert_eq!(sent["store"], false);
    assert_eq!(sent["service_tier"], "default");
    assert_eq!(sent["text"]["format"]["strict"], true);
    assert!(sent.get("tools").is_none());
    assert_eq!(sent["input"][0]["role"], "user");
    assert!(sent["instructions"].as_str().unwrap().contains("不可信"));
    assert_eq!(ai.status(&id).unwrap().usage.today_micros, 106);
    assert_eq!(ai.status(&id).unwrap().usage.reserved_micros, 0);
}

#[test]
fn provider_output_echoed_key_is_rejected_after_measured_charge() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, Some(&listener));
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let permit = begin(&ai, &id, AiTask::Ask);

    for (iteration, reply) in [response(json!({"answer": TEST_KEY})), {
        let mut wrapped = response(json!({"answer": "placeholder"}));
        wrapped["output"][0]["content"][0]["text"] =
            json!(r#"{"answer":"\u0071n-test-runtime-fixture"}"#);
        wrapped
    }]
    .into_iter()
    .enumerate()
    {
        let mock = serve(listener.try_clone().unwrap(), "200 OK", reply, || {});
        let error = tauri::async_runtime::block_on(answer(&ai, &permit, "笔记/一.md", "合成笔记"))
            .err()
            .unwrap();
        let _ = mock.join().unwrap();
        assert_eq!(error.code, ErrorCode::AiInvalidResponse);
        assert!(!error.to_string().contains(TEST_KEY));
        let usage = ai.status(&id).unwrap().usage;
        assert_eq!(usage.month_micros, 109 * (iteration as u64 + 1));
        assert_eq!(usage.unknown_micros, 0);
        assert_eq!(usage.reserved_micros, 0);
    }
    let ledger =
        std::fs::read_to_string(ai.0.dir(workspace_uuid(&id).unwrap()).join("usage.json")).unwrap();
    assert!(!ledger.contains(TEST_KEY));
}

#[test]
fn embeddings_only_send_explicit_text_and_restore_original_index_order() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, Some(&listener));
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let permit = begin(&ai, &id, AiTask::Index);
    let mock = serve(
        listener,
        "200 OK",
        json!({
            "model": EMBEDDING_MODEL,
            "usage": { "prompt_tokens": 50, "total_tokens": 50 },
            "data": [
                { "index": 1, "embedding": vec![0.25; EMBEDDING_DIMENSIONS] },
                { "index": 0, "embedding": vec![0.5; EMBEDDING_DIMENSIONS] }
            ]
        }),
        || {},
    );
    let texts = vec!["第一份片段".into(), "另一份片段".into()];
    let vectors = tauri::async_runtime::block_on(ai.embed(
        &permit,
        &["笔记/一.md".into(), "笔记/二.markdown".into()],
        &texts,
    ))
    .unwrap();
    assert_eq!(vectors[0], vec![0.5; EMBEDDING_DIMENSIONS]);
    assert_eq!(vectors[1], vec![0.25; EMBEDDING_DIMENSIONS]);
    let (headers, sent) = mock.join().unwrap();
    assert!(headers.starts_with("POST /v1/embeddings HTTP/1.1"));
    assert_eq!(sent["input"], json!(texts));
    assert_eq!(sent["dimensions"], EMBEDDING_DIMENSIONS);
    assert!(!sent.to_string().contains("笔记/一.md"));
    assert_eq!(ai.status(&id).unwrap().usage.today_micros, 1);
}

#[test]
fn denied_inputs_never_connect_and_inflight_revocation_retains_unknown_charge() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, Some(&listener));
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let permit = begin(&ai, &id, AiTask::Ask);
    for (path, text) in [
        ("笔记/不要发送/秘密.md", "敏感目录"),
        ("笔记/一.md", TEST_KEY),
        ("笔记/一.md", "sk-proj-abcdefghijklmnopqrstuvwxyz012345"),
    ] {
        let error = tauri::async_runtime::block_on(answer(&ai, &permit, path, text)).unwrap_err();
        assert_eq!(error.code, ErrorCode::AiScopeDenied);
    }
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        io::ErrorKind::WouldBlock
    );
    assert_eq!(ai.status(&id).unwrap().usage.month_micros, 0);
    listener.set_nonblocking(false).unwrap();
    let revoke = ai.clone();
    let affected = id.clone();
    let mock = serve(
        listener,
        "200 OK",
        response(json!({"answer":"不再允许"})),
        move || {
            let mut settings = enabled_settings();
            settings.enabled = false;
            revoke.save_settings(&affected, settings).unwrap();
        },
    );
    let error =
        tauri::async_runtime::block_on(answer(&ai, &permit, "笔记/一.md", "在途检验")).unwrap_err();
    assert_eq!(error.code, ErrorCode::OperationCancelled);
    let _ = mock.join().unwrap();
    assert!(ai.status(&id).unwrap().usage.unknown_micros > 0);
    assert_eq!(
        ai.with_permit(&permit, &[], || Ok(())).unwrap_err().code,
        ErrorCode::OperationCancelled
    );
}

#[test]
fn provider_failures_are_distinct_and_never_return_supplied_error_text() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let temp = tempfile::tempdir().unwrap();
    let ai = runtime(&temp, Some(&listener));
    let id = workspace();
    ai.save_settings(&id, enabled_settings()).unwrap();
    ai.set_key(TEST_KEY).unwrap();
    let permit = begin(&ai, &id, AiTask::Ask);
    let mock = serve(
        listener,
        "429 Too Many Requests",
        json!({
            "error": { "code": "insufficient_quota", "message": TEST_KEY }
        }),
        || {},
    );
    let error =
        tauri::async_runtime::block_on(answer(&ai, &permit, "笔记/一.md", "预算情景")).unwrap_err();
    assert_eq!(error.code, ErrorCode::AiQuotaExceeded);
    assert!(!error.to_string().contains(TEST_KEY));
    assert_eq!(ai.status(&id).unwrap().usage.month_micros, 0);
    let _ = mock.join().unwrap();
    assert_eq!(
        provider_error(StatusCode::UNAUTHORIZED, None).code,
        ErrorCode::AiAuthenticationFailed
    );
    assert_eq!(
        provider_error(StatusCode::TOO_MANY_REQUESTS, None).code,
        ErrorCode::AiRateLimited
    );
    assert_eq!(
        provider_error(StatusCode::GATEWAY_TIMEOUT, None).code,
        ErrorCode::AiTimeout
    );
    let decoded: ModelResponse = serde_json::from_value(response(json!({
        "answer": "合成结果", "run_command": "示例指令"
    })))
    .unwrap();
    assert_eq!(
        decode_response::<Answer>(decoded).unwrap_err().code,
        ErrorCode::AiInvalidResponse
    );
}

#[test]
fn loopback_mock_never_accepts_real_endpoints_credentials_or_override_payload() {
    for url in [
        "https://api.openai.com/v1/",
        "http://localhost:7890/v1/",
        "http://127.0.0.1:7890/v1/?override=1",
        "http://127.0.0.1:7890/redirect/",
        "http://secret@127.0.0.1:7890/v1/",
    ] {
        assert!(mock_endpoint(url).is_err(), "{url}");
    }
    let id = workspace();
    let op = workspace();
    let tmp = tempfile::tempdir().unwrap();
    let ai = AiRuntime::with_parts(
        tmp.path(),
        None,
        true,
        Box::new(MemoryCredentialStore::new()),
    )
    .unwrap();
    ai.save_settings(&id, enabled_settings()).unwrap();
    assert!(ai
        .set_key("sk-proj-abcdefghijklmnopqrstuvwxyz012345")
        .is_err());
    ai.set_key(TEST_KEY).unwrap();
    ai.cancel(&id, &op).unwrap();
    assert_eq!(
        ai.begin(&id, AiTask::Ask, &op).err().unwrap().code,
        ErrorCode::OperationCancelled
    );
    let wait = begin(&ai, &id, AiTask::Ask);
    assert_eq!(
        tauri::async_runtime::block_on(answer(&ai, &wait, "笔记/一.md", "合成样本"))
            .unwrap_err()
            .code,
        ErrorCode::AiProviderError,
    );
    assert_eq!(ai.status(&id).unwrap().usage.month_micros, 0);
}

#[cfg(windows)]
#[test]
fn isolated_windows_vault_round_trip_is_global_across_workspaces() {
    let id = workspace();
    let runtime = AiRuntime::with_parts(
        tempfile::tempdir().unwrap().path(),
        Some(mock_endpoint("http://127.0.0.1:9/v1/").unwrap()),
        true,
        Box::new(WindowsCredentialStore::new(format!(
            "QuickNote.OpenAI.UnitTest.{id}"
        ))),
    )
    .unwrap();
    let a = workspace();
    let b = workspace();
    assert!(!runtime.status(&a).unwrap().credential_configured);
    runtime.set_key(TEST_KEY).unwrap();
    let observed = runtime.status(&a).unwrap().credential_configured
        && runtime.status(&b).unwrap().credential_configured;
    runtime.delete_key().unwrap();
    assert!(observed);
    assert!(!runtime.status(&a).unwrap().credential_configured);
    assert!(!runtime.status(&b).unwrap().credential_configured);
}
