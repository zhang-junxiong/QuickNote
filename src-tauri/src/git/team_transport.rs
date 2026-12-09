use std::str;
use std::time::Duration;

use reqwest::header::{HeaderValue, ACCEPT, AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE};
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url};

use crate::domain::error::{AppError, ErrorCode};

use super::{auth::GitAuth, sync, team_objects::MAX_BLOB_BYTES};

const ADVERTISEMENT_TYPE: &str = "application/x-git-upload-pack-advertisement";
const REQUEST_TYPE: &str = "application/x-git-upload-pack-request";
const RESULT_TYPE: &str = "application/x-git-upload-pack-result";
const MAX_PACKET_BYTES: usize = 65_520;
const MAX_ADVERTISEMENT_BYTES: usize = 64 * 1024;
const MAX_REFS_BYTES: usize = 64 * 1024;
const MAX_METADATA_PACK_BYTES: usize = 32 * 1024 * 1024;
const MAX_METADATA_PACK_OBJECTS: u32 = 100_000;
const MAX_BLOB_PACK_BYTES: usize = MAX_BLOB_BYTES + 64 * 1024;
const MAX_SIDEBAND_OVERHEAD: usize = 2 * 1024 * 1024;

/// Only transfer framing is verified here. Quarantine and validate the pack
/// inventory and expected object in the object store before accepting it.
pub(crate) struct MetadataPack {
    pub(crate) head: String,
    pub(crate) bytes: Vec<u8>,
}

pub(crate) struct TeamTransport {
    http: Client,
    base: Url,
    authorization: HeaderValue,
}

impl TeamTransport {
    pub(crate) fn new(remote: &str, auth: &GitAuth) -> Result<Self, AppError> {
        Self::for_host(remote, auth, "gitee.com")
    }

    /// Browse tree metadata with an authenticated, provider-selected HTTPS host.
    pub(crate) fn for_host(remote: &str, auth: &GitAuth, host: &str) -> Result<Self, AppError> {
        sync::validate_sync_remote_url(remote)?;
        let base = Url::parse(remote).map_err(|_| invalid_remote())?;
        if !matches!(host, "github.com" | "gitee.com")
            || base.scheme() != "https"
            || base.host_str() != Some(host)
        {
            return Err(invalid_remote());
        }
        // Reject implicit normalization, including dot segments, a blank
        // path component or an explicitly supplied default HTTPS port.
        let segments: Vec<&str> = base.path_segments().ok_or_else(invalid_remote)?.collect();
        let [owner, repository] = segments.as_slice() else {
            return Err(invalid_remote());
        };
        if *repository == ".git" || remote != format!("https://{host}/{owner}/{repository}") {
            return Err(invalid_remote());
        }
        let mut base = base;
        let path = base.path().strip_suffix(".git").unwrap_or(base.path());
        base.set_path(&format!("{path}.git/"));
        Self::from_git_base(base, auth)
    }

    fn from_git_base(base: Url, auth: &GitAuth) -> Result<Self, AppError> {
        let authorization = auth.authorization_header();
        let mut authorization = HeaderValue::from_str(
            authorization
                .strip_prefix("Authorization: ")
                .ok_or_else(invalid_remote)?,
        )
        .map_err(|_| invalid_remote())?;
        authorization.set_sensitive(true);

        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(90));
        #[cfg(test)]
        let http = http.no_proxy();
        let http = http.build().map_err(map_network_error)?;
        Ok(Self {
            http,
            base,
            authorization,
        })
    }

    /// Discover a fresh v2 filter advertisement, ask for one exact branch,
    /// then fetch its observed full object ID.
    pub(crate) async fn fetch_branch(
        &self,
        branch: &str,
        expected_tip: Option<&str>,
    ) -> Result<MetadataPack, AppError> {
        if expected_tip.is_some_and(|oid| !is_oid(oid)) {
            return Err(invalid_oid());
        }
        let head = self.branch_head(branch).await?;
        if expected_tip.is_some_and(|oid| oid != head) {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "远端分支已变化，请重新预览团队目录",
            ));
        }
        let bytes = self
            .fetch_exact(&head, MAX_METADATA_PACK_BYTES, MAX_METADATA_PACK_OBJECTS)
            .await?;
        Ok(MetadataPack { head, bytes })
    }

    pub(crate) async fn branch_head(&self, branch: &str) -> Result<String, AppError> {
        sync::validate_branch(branch)?;
        if !self.discover().await?.ls_refs {
            return Err(unsupported_remote());
        }
        let reference = format!("refs/heads/{branch}");
        let prefix = format!("ref-prefix {reference}");
        let refs = self
            .post(command("ls-refs", &[&prefix]), MAX_REFS_BYTES)
            .await?;
        parse_branch_head(&refs, &reference)
    }

    /// Call only with an object ID from an approved directory in a pinned
    /// tree. The receiver must accept only that single verified blob object.
    pub(crate) async fn fetch_blob(&self, oid: &str) -> Result<Vec<u8>, AppError> {
        if !is_oid(oid) {
            return Err(invalid_oid());
        }
        self.discover().await?;
        let pack = self.fetch_exact(oid, MAX_BLOB_PACK_BYTES, 1).await?;
        validate_blob_header(&pack)?;
        Ok(pack)
    }

    async fn discover(&self) -> Result<Capabilities, AppError> {
        let mut url = self.endpoint("info/refs")?;
        url.query_pairs_mut()
            .append_pair("service", "git-upload-pack");
        let response = self
            .request(self.http.get(url))
            .header(ACCEPT, ADVERTISEMENT_TYPE)
            .send()
            .await
            .map_err(map_network_error)?;
        let bytes = read_response(response, ADVERTISEMENT_TYPE, MAX_ADVERTISEMENT_BYTES).await?;
        parse_advertisement(&bytes)
    }

    async fn fetch_exact(
        &self,
        oid: &str,
        pack_limit: usize,
        object_limit: u32,
    ) -> Result<Vec<u8>, AppError> {
        let want = format!("want {oid}");
        // Request the pack in one round. Omit thin-pack, packfile URIs,
        // submodules and any unfiltered fallback.
        let request = command(
            "fetch",
            &[
                "no-progress",
                "ofs-delta",
                "filter blob:none",
                &want,
                "done",
            ],
        );
        let bytes = self
            .post(request, pack_limit + MAX_SIDEBAND_OVERHEAD)
            .await?;
        parse_pack(&bytes, pack_limit, object_limit)
    }

    async fn post(&self, body: Vec<u8>, limit: usize) -> Result<Vec<u8>, AppError> {
        let url = self.endpoint("git-upload-pack")?;
        let response = self
            .request(self.http.post(url))
            .header(CONTENT_TYPE, REQUEST_TYPE)
            .header(ACCEPT, RESULT_TYPE)
            .body(body)
            .send()
            .await
            .map_err(map_network_error)?;
        read_response(response, RESULT_TYPE, limit).await
    }

    fn endpoint(&self, path: &str) -> Result<Url, AppError> {
        self.base.join(path).map_err(|_| invalid_remote())
    }

    fn request(&self, builder: RequestBuilder) -> RequestBuilder {
        builder
            .header(AUTHORIZATION, self.authorization.clone())
            .header("Git-Protocol", "version=2")
            .header(CACHE_CONTROL, "no-cache")
    }
}

fn invalid_remote() -> AppError {
    AppError::invalid_argument("读取远端目录需要该平台规范的 HTTPS 仓库地址")
}

fn invalid_oid() -> AppError {
    AppError::invalid_argument("团队目录需要完整的 Git 对象 ID")
}

fn unsupported_remote() -> AppError {
    AppError::new(
        ErrorCode::CloudUnsupported,
        "远端未提供团队目录同步需要的 Git v2 过滤能力",
    )
}

fn invalid_packet() -> AppError {
    AppError::new(
        ErrorCode::GitNetworkError,
        "远端返回了无法验证的 Git 协议响应，团队目录同步已停止",
    )
}

fn over_limit() -> AppError {
    AppError::new(
        ErrorCode::GitNetworkError,
        "团队目录同步的 Git 响应超过大小限制",
    )
}

fn map_network_error(error: reqwest::Error) -> AppError {
    if error.is_timeout() {
        AppError::new(ErrorCode::GitTimeout, "连接团队目录远端超时")
    } else {
        AppError::new(ErrorCode::GitNetworkError, "无法连接团队目录远端")
    }
}

async fn read_response(
    mut response: Response,
    expected_media_type: &str,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => {
            return Err(AppError::new(
                ErrorCode::GitAuthenticationFailed,
                "读取远端目录的凭据无效，请重新授权",
            ));
        }
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            return Err(AppError::new(
                ErrorCode::GitPermissionDenied,
                "当前账号无权读取该仓库的目录",
            ));
        }
        StatusCode::TOO_MANY_REQUESTS => {
            return Err(AppError::new(
                ErrorCode::CloudRateLimited,
                "远端仓库请求过于频繁",
            ));
        }
        status => {
            return Err(AppError::new(
                ErrorCode::GitNetworkError,
                format!("远端仓库目录请求失败（HTTP {}）", status.as_u16()),
            ));
        }
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        .and_then(|header| header.split(';').next())
        .map(str::trim);
    if !content_type.is_some_and(|content| content.eq_ignore_ascii_case(expected_media_type)) {
        return Err(unsupported_remote());
    }
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(over_limit());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(map_network_error)? {
        if chunk.len() > limit - bytes.len() {
            return Err(over_limit());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn is_oid(oid: &str) -> bool {
    oid.len() == 40
        && oid
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && oid.bytes().any(|byte| byte != b'0')
}

fn command(name: &str, arguments: &[&str]) -> Vec<u8> {
    fn line(bytes: &mut Vec<u8>, value: &str) {
        bytes.extend_from_slice(format!("{:04x}", value.len() + 5).as_bytes());
        bytes.extend_from_slice(value.as_bytes());
        bytes.push(b'\n');
    }
    let mut bytes = Vec::new();
    line(&mut bytes, &format!("command={name}"));
    bytes.extend_from_slice(b"0001");
    for argument in arguments {
        line(&mut bytes, argument);
    }
    bytes.extend_from_slice(b"0000");
    bytes
}

#[derive(PartialEq, Eq)]
enum Packet<'a> {
    Flush,
    Delimiter,
    ResponseEnd,
    Data(&'a [u8]),
}

struct Packets<'a>(&'a [u8]);

impl<'a> Packets<'a> {
    fn next(&mut self) -> Result<Packet<'a>, AppError> {
        let (prefix, rest) = self.0.split_at_checked(4).ok_or_else(invalid_packet)?;
        let length = str::from_utf8(prefix)
            .ok()
            .filter(|prefix| prefix.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .and_then(|prefix| usize::from_str_radix(prefix, 16).ok())
            .ok_or_else(invalid_packet)?;
        self.0 = rest;
        match length {
            0 => Ok(Packet::Flush),
            1 => Ok(Packet::Delimiter),
            2 => Ok(Packet::ResponseEnd),
            4..=MAX_PACKET_BYTES => {
                let (data, rest) = self
                    .0
                    .split_at_checked(length - 4)
                    .ok_or_else(invalid_packet)?;
                self.0 = rest;
                Ok(Packet::Data(data))
            }
            _ => Err(invalid_packet()),
        }
    }

    fn read_line(bytes: &[u8]) -> Result<&str, AppError> {
        str::from_utf8(bytes.strip_suffix(b"\n").ok_or_else(invalid_packet)?)
            .ok()
            .filter(|line| {
                !line.is_empty() && line.chars().all(|character| !character.is_control())
            })
            .ok_or_else(invalid_packet)
    }

    fn finish(self) -> Result<(), AppError> {
        // Some stateless transports additionally mark the end of the response.
        if self.0.is_empty() || self.0 == b"0002" {
            Ok(())
        } else {
            Err(invalid_packet())
        }
    }
}

struct Capabilities {
    ls_refs: bool,
}

fn parse_advertisement(bytes: &[u8]) -> Result<Capabilities, AppError> {
    let mut packets = Packets(bytes);
    let mut first = packets.next()?;
    if first == Packet::Data(b"# service=git-upload-pack\n") {
        if packets.next()? != Packet::Flush {
            return Err(invalid_packet());
        }
        first = packets.next()?;
    }
    if first != Packet::Data(b"version 2\n") {
        return Err(unsupported_remote());
    }

    let mut capabilities = std::collections::BTreeMap::new();
    loop {
        let line = match packets.next()? {
            Packet::Data(data) => Packets::read_line(data)?,
            Packet::Flush => break,
            _ => return Err(invalid_packet()),
        };
        let (name, value) = line.split_once('=').unwrap_or((line, ""));
        if !line.is_ascii()
            || name.is_empty()
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            || capabilities.insert(name, value).is_some()
        {
            return Err(invalid_packet());
        }
    }
    packets.finish()?;
    if !capabilities.get("fetch").is_some_and(|features| {
        features
            .split_ascii_whitespace()
            .any(|feature| feature == "filter")
    }) || capabilities
        .get("object-format")
        .is_some_and(|format| *format != "sha1")
    {
        return Err(unsupported_remote());
    }
    Ok(Capabilities {
        ls_refs: capabilities.contains_key("ls-refs"),
    })
}

fn parse_branch_head(bytes: &[u8], reference: &str) -> Result<String, AppError> {
    let mut packets = Packets(bytes);
    let mut head = None;
    loop {
        let values = match packets.next()? {
            Packet::Data(data) => Packets::read_line(data)?,
            Packet::Flush => break,
            _ => return Err(invalid_packet()),
        };
        let mut values = values.split(' ');
        let oid = values
            .next()
            .filter(|oid| is_oid(oid))
            .ok_or_else(invalid_packet)?;
        let name = values
            .next()
            .filter(|name| !name.is_empty())
            .ok_or_else(invalid_packet)?;
        // ref-prefix is advisory in v2. Never substitute a neighbor ref.
        if name == reference && head.replace(oid).is_some() {
            return Err(invalid_packet());
        }
    }
    packets.finish()?;
    head.map(str::to_string)
        .ok_or_else(|| AppError::new(ErrorCode::GitMergeConflict, "远端没有配置的团队目录分支"))
}

fn parse_pack(bytes: &[u8], limit: usize, object_limit: u32) -> Result<Vec<u8>, AppError> {
    let mut packets = Packets(bytes);
    if packets.next()? != Packet::Data(b"packfile\n") {
        return Err(invalid_packet());
    }
    let mut pack = Vec::new();
    loop {
        let data = match packets.next()? {
            Packet::Data(data) => data,
            Packet::Flush => break,
            _ => return Err(invalid_packet()),
        };
        match data.split_first() {
            Some((1, data)) => {
                if data.len() > limit - pack.len() {
                    return Err(over_limit());
                }
                pack.extend_from_slice(data);
            }
            Some((2, _)) => {}
            // Sideband 3 is fatal. Never display remote protocol strings.
            _ => return Err(invalid_packet()),
        }
    }
    packets.finish()?;
    // A SHA-1 pack has a 12-byte header and a 20-byte trailer.
    if pack.len() < 32 || !pack.starts_with(b"PACK") || !matches!(pack[4..8], [0, 0, 0, 2 | 3]) {
        return Err(invalid_packet());
    }
    let object_count = u32::from_be_bytes([pack[8], pack[9], pack[10], pack[11]]);
    if object_count == 0 || object_count > object_limit {
        return Err(over_limit());
    }
    Ok(pack)
}

fn validate_blob_header(pack: &[u8]) -> Result<(), AppError> {
    // One object without a thin-pack dependency must be a base blob, not a delta.
    // The object header's first byte encodes type and four size bits, with seven
    // additional size bits per subsequent byte. Leave the SHA-1 trailer out.
    let mut entry = pack[12..pack.len() - 20].iter().copied();
    let mut byte = entry.next().ok_or_else(invalid_packet)?;
    if byte & 0x70 != 0x30 {
        return Err(invalid_packet());
    }
    let mut size = u32::from(byte & 0x0f);
    for shift in [4, 11, 18, 25] {
        if byte & 0x80 == 0 {
            break;
        }
        byte = entry.next().ok_or_else(invalid_packet)?;
        size |= u32::from(byte & 0x7f) << shift;
    }
    if byte & 0x80 != 0 || entry.next().is_none() {
        return Err(invalid_packet());
    }
    if size > MAX_BLOB_BYTES as u32 {
        return Err(over_limit());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread;

    use super::*;

    const HEAD: &str = "0123456789abcdef0123456789abcdef01234567";
    const BLOB: &str = "123456789abcdef0123456789abcdef012345678";

    fn packet(bytes: &[u8]) -> Vec<u8> {
        let mut result = format!("{:04x}", bytes.len() + 4).into_bytes();
        result.extend_from_slice(bytes);
        result
    }

    fn lines(values: &[&str]) -> Vec<u8> {
        let mut response: Vec<u8> = values
            .iter()
            .flat_map(|line| packet(line.as_bytes()))
            .collect();
        response.extend_from_slice(b"0000");
        response
    }

    fn advertisement(version: &str, fetch: &str) -> Vec<u8> {
        lines(&[version, "ls-refs=unborn\n", fetch, "object-format=sha1\n"])
    }

    fn pack_frame(object_count: u32) -> (Vec<u8>, Vec<u8>) {
        let mut pack = b"PACK\0\0\0\x02".to_vec();
        pack.extend(object_count.to_be_bytes());
        pack.extend([0x31, 0x78]);
        pack.extend([0; 20]);
        let mut response = packet(b"packfile\n");
        response.extend(packet(b"\x01PA"));
        response.extend(packet(b"\x02"));
        let remainder = [&[1], &pack[2..]].concat();
        response.extend(packet(&remainder));
        response.extend_from_slice(b"00000002");
        (response, pack)
    }

    struct Request {
        path: String,
        body: Vec<u8>,
    }

    fn read_request(stream: &mut TcpStream) -> Request {
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut path = String::new();
        reader.read_line(&mut path).unwrap();
        let mut body_length: usize = 0;
        let mut git_v2 = false;
        let mut authorized = false;
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            let line = line.to_ascii_lowercase();
            if let Some(value) = line.strip_prefix("content-length: ") {
                body_length = value.trim().parse().unwrap();
            }
            git_v2 |= line.trim() == "git-protocol: version=2";
            authorized |= line.starts_with("authorization: basic ");
        }
        assert!(
            git_v2 && authorized,
            "missing protocol or fixture auth headers"
        );
        assert!(body_length < 1024);
        let mut body = vec![0; body_length];
        reader.read_exact(&mut body).unwrap();
        Request { path, body }
    }

    fn mock<R>(
        responses: Vec<(&'static str, Vec<u8>)>,
        run: impl FnOnce(TeamTransport) -> R,
    ) -> (R, Vec<Request>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = Url::parse(&format!(
            "http://{}/fixture/example.git/",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let stopped = Arc::new(AtomicBool::new(false));
        let signal = stopped.clone();
        let handle = thread::spawn(move || {
            let mut requests = Vec::new();
            while !signal.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let request = read_request(&mut stream);
                        let (media_type, body) = responses
                            .get(requests.len())
                            .map_or(("text/plain", &[][..]), |(media_type, body)| {
                                (*media_type, body.as_slice())
                            });
                        if media_type.is_empty() {
                            requests.push(request);
                            continue; // Drop the socket with no response.
                        }
                        write!(stream,
                            "HTTP/1.1 200 OK\r\nContent-Type: {media_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        ).unwrap();
                        stream.write_all(body).unwrap();
                        requests.push(request);
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2))
                    }
                    Err(error) => panic!("test server failed: {error}"),
                }
            }
            requests
        });
        let transport =
            TeamTransport::from_git_base(base, &GitAuth::new("fixture", "test-token").unwrap())
                .unwrap();
        let result = run(transport);
        stopped.store(true, Ordering::Release);
        (result, handle.join().unwrap())
    }

    fn assert_get(request: &Request) {
        assert_eq!(
            request.path,
            "GET /fixture/example.git/info/refs?service=git-upload-pack HTTP/1.1\r\n"
        );
        assert!(request.body.is_empty());
    }

    #[test]
    fn no_pack_post_when_version_filter_or_advertisement_is_invalid() {
        let mut malformed = advertisement("version 2\n", "fetch=shallow filter\n");
        malformed.pop();
        let cases = [
            (
                ADVERTISEMENT_TYPE,
                advertisement("version 1\n", "fetch=shallow filter\n"),
            ),
            (
                ADVERTISEMENT_TYPE,
                advertisement("version 2\n", "fetch=shallow no-filter\n"),
            ),
            (ADVERTISEMENT_TYPE, malformed),
            ("text/plain", advertisement("version 2\n", "fetch=filter\n")),
        ];
        for (media_type, advertised) in cases {
            for blob in [false, true] {
                let (failed, requests) =
                    mock(vec![(media_type, advertised.clone())], |transport| {
                        tauri::async_runtime::block_on(async {
                            if blob {
                                transport.fetch_blob(BLOB).await.is_err()
                            } else {
                                transport.fetch_branch("main", None).await.is_err()
                            }
                        })
                    });
                assert!(failed);
                assert_eq!(
                    requests.len(),
                    1,
                    "unexpected POST without valid v2 filter advertisement"
                );
                assert_get(&requests[0]);
            }
        }
    }

    #[test]
    fn malformed_duplicate_or_moved_ref_never_reaches_pack_request() {
        let main = format!("{HEAD} refs/heads/main\n");
        let near = format!("{HEAD} refs/heads/main-longer\n");
        for response in [
            lines(&["error not-a-reference\n"]),
            lines(&[&main, &main]),
            lines(&[&near]),
            lines(&[&main]),
        ] {
            let (failed, requests) = mock(
                vec![
                    (
                        ADVERTISEMENT_TYPE,
                        advertisement("version 2\n", "fetch=filter\n"),
                    ),
                    (RESULT_TYPE, response),
                ],
                |transport| {
                    tauri::async_runtime::block_on(async {
                        transport.fetch_branch("main", Some(BLOB)).await.is_err()
                    })
                },
            );
            assert!(failed);
            assert_eq!(requests.len(), 2);
            assert_get(&requests[0]);
            assert_eq!(
                requests[1].body,
                command("ls-refs", &["ref-prefix refs/heads/main"])
            );
        }
    }

    #[test]
    fn requests_exact_pinned_branch_and_single_blob_with_explicit_filter() {
        let (frame, pack) = pack_frame(1);
        let main = format!("{HEAD} refs/heads/main\n");
        let neighbor = format!("{BLOB} refs/heads/main-测试\n");
        let (metadata, requests) = mock(
            vec![
                (
                    ADVERTISEMENT_TYPE,
                    advertisement("version 2\n", "fetch=shallow filter\n"),
                ),
                (RESULT_TYPE, lines(&[&neighbor, &main])),
                (RESULT_TYPE, frame.clone()),
            ],
            |transport| {
                tauri::async_runtime::block_on(async {
                    transport.fetch_branch("main", Some(HEAD)).await.unwrap()
                })
            },
        );
        assert_eq!(metadata.head, HEAD);
        assert_eq!(metadata.bytes, pack);
        assert_eq!(requests.len(), 3);
        assert_get(&requests[0]);
        assert_eq!(
            requests[1].body,
            command("ls-refs", &["ref-prefix refs/heads/main"])
        );
        assert_eq!(
            requests[2].path,
            "POST /fixture/example.git/git-upload-pack HTTP/1.1\r\n"
        );
        assert_eq!(
            requests[2].body,
            command(
                "fetch",
                &[
                    "no-progress",
                    "ofs-delta",
                    "filter blob:none",
                    &format!("want {HEAD}"),
                    "done"
                ]
            ),
        );
        let (blob, requests) = mock(
            vec![
                (
                    ADVERTISEMENT_TYPE,
                    advertisement("version 2\n", "fetch=filter\n"),
                ),
                (RESULT_TYPE, frame),
            ],
            |transport| {
                tauri::async_runtime::block_on(async { transport.fetch_blob(BLOB).await.unwrap() })
            },
        );
        assert_eq!(blob, pack);
        assert_eq!(requests.len(), 2);
        assert_get(&requests[0]);
        assert_eq!(
            requests[1].body,
            command(
                "fetch",
                &[
                    "no-progress",
                    "ofs-delta",
                    "filter blob:none",
                    &format!("want {BLOB}"),
                    "done"
                ]
            )
        );
    }

    #[test]
    fn invalid_sidebands_and_pack_sizes_are_rejected_without_fallback() {
        let (pack, _) = pack_frame(2);
        let mut fatal = packet(b"packfile\n");
        fatal.extend(packet(b"\x03untrusted remote details"));
        fatal.extend_from_slice(b"0000");
        let mut wrong_section = packet(b"packfile-uris\n");
        wrong_section.extend_from_slice(&pack);
        for frame in [pack, fatal, wrong_section, b"0018packfile\n".to_vec()] {
            let (failed, requests) = mock(
                vec![
                    (
                        ADVERTISEMENT_TYPE,
                        advertisement("version 2\n", "fetch=filter\n"),
                    ),
                    (RESULT_TYPE, frame),
                ],
                |transport| {
                    tauri::async_runtime::block_on(async {
                        transport.fetch_blob(BLOB).await.is_err()
                    })
                },
            );
            assert!(failed);
            assert_eq!(requests.len(), 2);
        }
    }

    #[test]
    fn declared_blob_size_and_type_are_bounded_before_indexing() {
        let checked = |entry: &[u8]| {
            let mut bytes = b"PACK\0\0\0\x02\0\0\0\x01".to_vec();
            bytes.extend_from_slice(entry);
            bytes.extend([0; 20]);
            validate_blob_header(&bytes)
        };
        // Size is little-endian in groups of four and then seven bits.
        assert!(checked(&[0xb0, 0x80, 0x80, 0x40, 0x78]).is_ok());
        assert!(checked(&[0xb1, 0x80, 0x80, 0x40, 0x78]).is_err());
        assert!(checked(&[0x30, 0x78]).is_ok());
        assert!(checked(&[0x11, 0x78]).is_err());
        assert!(checked(&[0x61, 0x78]).is_err());
        assert!(checked(&[0xb1, 0x80]).is_err());
        assert!(checked(&[0x31]).is_err());
    }

    #[test]
    fn constructor_rejects_noncanonical_origins() {
        let auth = GitAuth::new("fixture", "test-token").unwrap();
        assert!(TeamTransport::new("https://gitee.com/owner/repository.git", &auth).is_ok());
        assert!(TeamTransport::new("https://gitee.com/owner/repository", &auth).is_ok());
        for remote in [
            "http://gitee.com/owner/repository.git",
            "https://gitee.com:443/owner/repository.git",
            "https://github.com/owner/repository.git",
            "https://gitee.com/owner/other/../repository.git",
            "https://gitee.com//owner/repository.git",
            "https://gitee.com/owner/repository.git/",
            "https://user@gitee.com/owner/repository.git",
            "https://gitee.com/owner/repository.git?token=x",
        ] {
            assert!(TeamTransport::new(remote, &auth).is_err(), "{remote}");
        }
    }
    #[test]
    fn transport_interruption_does_not_trigger_unfiltered_retry() {
        let refs = lines(&[&format!("{HEAD} refs/heads/main\n")]);
        let (result, requests) = mock(
            vec![
                (
                    ADVERTISEMENT_TYPE,
                    advertisement("version 2\n", "fetch=filter\n"),
                ),
                (RESULT_TYPE, refs),
                ("", Vec::new()),
            ],
            |transport| tauri::async_runtime::block_on(transport.fetch_branch("main", Some(HEAD))),
        );
        assert!(result.is_err());
        assert_eq!(requests.len(), 3);
        assert_get(&requests[0]);
        assert!(requests[2]
            .body
            .windows(b"filter blob:none".len())
            .any(|x| x == b"filter blob:none"));
    }
}
