//! Access only the explicitly shared directory. Never query a workspace-wide
//! index, register a workspace, follow a link, or modify an existing note.
use super::{notes, wiki_model, workspace};
use crate::agent_protocol::{Request, MAX_BODY};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};
use crate::git::team_objects::is_public_path;
use crate::security::assets::{guard_attachment_entry, guard_attachment_source};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::File;
use std::io::Write;

const SEARCH_BUDGET: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Access {
    pub session: String,
    pub workspace_id: String,
    pub folder: String,
    pub allow_create: bool,
}
pub(crate) struct Grant {
    pub access: Access,
    root_identity: String,
    folder_identity: String,
}

pub(crate) fn revoked() -> AppError {
    AppError::new(
        ErrorCode::WorkspaceInvalid,
        "授权已失效，请在 QuickNote 重新核对目录",
    )
}
fn invalid() -> AppError {
    AppError::invalid_argument("仅允许授权范围内的普通 Markdown 笔记")
}
fn public(path: &str) -> bool {
    wiki_model::check_relative(path).is_ok()
        && is_public_path(path)
        && !path.split('/').any(workspace::should_skip)
}

fn open_folder(root: &WorkspaceRoot, folder: &str) -> Result<(WorkspaceRoot, Vec<File>), AppError> {
    let mut path = root.path().to_path_buf();
    let mut held = vec![guard_attachment_entry(&path, true, true)?];
    if !folder.is_empty() {
        if !public(folder) {
            return Err(invalid());
        }
        for part in folder.split('/') {
            path.push(part);
            held.push(guard_attachment_entry(&path, true, true)?);
            if path.canonicalize()? != path {
                return Err(invalid());
            }
        }
    }
    Ok((WorkspaceRoot::new(&path)?, held))
}

impl Grant {
    pub fn new(
        root: &WorkspaceRoot,
        workspace_id: String,
        folder: String,
        allow_create: bool,
    ) -> Result<Self, AppError> {
        let (dir, _held) = open_folder(root, &folder)?;
        Ok(Self {
            access: Access {
                workspace_id,
                folder,
                allow_create,
                session: uuid::Uuid::new_v4().to_string(),
            },
            root_identity: directory_identity(root.path())?,
            folder_identity: directory_identity(dir.path())?,
        })
    }
    pub fn checked(&self, root: &WorkspaceRoot) -> Result<(WorkspaceRoot, Vec<File>), AppError> {
        let (dir, held) = open_folder(root, &self.access.folder).map_err(|_| revoked())?;
        if self.root_identity != directory_identity(root.path())?
            || self.folder_identity != directory_identity(dir.path())?
        {
            return Err(revoked());
        }
        Ok((dir, held))
    }
    pub fn apply(
        &self,
        root: &WorkspaceRoot,
        request: Request,
        current: impl Fn() -> bool,
    ) -> Result<Value, AppError> {
        let session = match &request {
            Request::Status => &self.access.session,
            Request::List { session, .. }
            | Request::Search { session, .. }
            | Request::Read { session, .. }
            | Request::Capture { session, .. } => session,
        };
        if session != &self.access.session || !current() {
            return Err(revoked());
        }
        let (dir, _held) = self.checked(root)?;
        let data = match request {
            Request::Status => json!(self.access),
            Request::List { limit, .. } => find(&dir, None, limit, &current)?,
            Request::Search { limit, query, .. } => find(&dir, Some(&query), limit, &current)?,
            Request::Read { path, .. } => {
                let item = read(&dir, &path)?;
                json!({"path":path,"content":item.content,"revision":item.revision})
            }
            Request::Capture { title, content, .. } => {
                if !self.access.allow_create {
                    return Err(AppError::invalid_argument("当前授权为只读，未创建笔记"));
                }
                return capture(&dir, &title, &content, current);
            }
        };
        if !current() {
            return Err(revoked());
        }
        Ok(data)
    }
}

fn read(dir: &WorkspaceRoot, path: &str) -> Result<crate::domain::dto::NoteDocument, AppError> {
    if !public(path) || !notes::is_markdown(path) {
        return Err(invalid());
    }
    let (_, _guards) = guard_attachment_source(dir, path).map_err(|_| invalid())?;
    notes::read_wiki_source(dir, path)
        .map_err(|_| AppError::new(ErrorCode::NoteNotFound, "文件不可用或超过读取限制"))
}

fn find(
    dir: &WorkspaceRoot,
    term: Option<&str>,
    limit: u32,
    current: &impl Fn() -> bool,
) -> Result<Value, AppError> {
    if !(1..=100).contains(&limit) {
        return Err(AppError::invalid_argument("数量应为 1 至 100"));
    }
    let query = term.map(|value| value.trim().to_lowercase());
    if query
        .as_ref()
        .is_some_and(|value| value.is_empty() || value.len() > 2048 || value.contains(['\r', '\n']))
    {
        return Err(AppError::invalid_argument(
            "请输入 1 至 2048 字节的单行关键词",
        ));
    }
    let scan = workspace::scan(dir);
    let mut incomplete = scan.truncated || !scan.warnings.is_empty();
    let mut hits = vec![];
    let mut remaining = SEARCH_BUDGET;
    for entry in scan.entries {
        if entry.is_dir
            || !public(&entry.relative_path)
            || !notes::is_markdown(&entry.relative_path)
        {
            continue;
        }
        if !current() {
            return Err(revoked());
        }
        if hits.len() == limit as usize {
            incomplete = true;
            break;
        }
        let path = entry.relative_path;
        let Some(keyword) = query.as_deref() else {
            if guard_attachment_source(dir, &path).is_ok() {
                hits.push(json!({"path":path,"bytes":entry.size}));
            } else {
                incomplete = true;
            }
            continue;
        };
        if entry.size > remaining {
            incomplete = true;
            continue;
        }
        let Ok(note) = read(dir, &path) else {
            incomplete = true;
            continue;
        };
        let size = note.content.len() as u64;
        if size > remaining {
            incomplete = true;
            continue;
        }
        remaining -= size;
        let found = note
            .content
            .lines()
            .enumerate()
            .find(|(_, line)| line.to_lowercase().contains(keyword));
        if path.to_lowercase().contains(keyword) || found.is_some() {
            hits.push(json!({"path":path,"line":found.map(|(i,_)|i+1),"excerpt":found.map(|(_,line)|line.chars().take(240).collect::<String>())}));
        }
    }
    Ok(json!({"items":hits,"incomplete":incomplete}))
}

fn capture(
    dir: &WorkspaceRoot,
    title: &str,
    content: &str,
    current: impl Fn() -> bool,
) -> Result<Value, AppError> {
    if content.trim().is_empty() || content.len() > MAX_BODY || content.contains('\0') {
        return Err(AppError::invalid_argument(
            "请输入不超过 256 KiB 的 Markdown 正文",
        ));
    }
    let name = if notes::is_markdown(title) {
        title.to_owned()
    } else {
        format!("{title}.md")
    };
    if title.trim() != title
        || title.trim().is_empty()
        || title.ends_with('.')
        || name.contains(['/', '\\'])
        || name.encode_utf16().count() > 180
        || !public(&name)
    {
        return Err(invalid());
    }
    let target = dir.resolve_for_write(&name)?;
    let mut temp = tempfile::Builder::new()
        .prefix(".quicknote-tmp-")
        .tempfile_in(dir.path())?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    if !current() {
        return Err(revoked());
    }
    temp.persist_noclobber(&target).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            AppError::new(ErrorCode::NoteAlreadyExists, "同名笔记已存在，没有覆盖")
        } else {
            AppError::new(ErrorCode::IoError, "新建未完成，请核对文件后再操作")
        }
    })?;
    Ok(json!({"path":name,"revision":notes::revision_of(content.as_bytes()),"bytes":content.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::{Arc, Barrier},
    };
    fn fixture(allow: bool) -> (tempfile::TempDir, WorkspaceRoot, Grant) {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("workspace");
        fs::create_dir_all(base.join("项目/子目录")).unwrap();
        fs::write(base.join("项目/子目录/计划.md"), "第一行\n周五讨论").unwrap();
        fs::write(base.join("项目/.private.md"), "周五不显示").unwrap();
        fs::write(base.join("项目外.md"), "外部").unwrap();
        let root = WorkspaceRoot::new(&base).unwrap();
        let grant = Grant::new(&root, "ws".into(), "项目".into(), allow).unwrap();
        (tmp, root, grant)
    }
    fn create(id: &str, title: &str, body: &str) -> Request {
        Request::Capture {
            session: id.into(),
            title: title.into(),
            content: body.into(),
        }
    }
    #[test]
    fn folder_scope_rejects_escape_hidden_absolute_alias_and_wrong_session() {
        let (_tmp, root, g) = fixture(false);
        let id = &g.access.session;
        for path in [
            "../项目外.md",
            "D:/项目外.md",
            ".private.md",
            "子目录/../别的.md",
            "子目录\\计划.md",
            ".quicknote/workspace.json",
            "子目录/计划.md:note",
            "QuickNote-Vault.kdbx",
        ] {
            let request = Request::Read {
                session: id.clone(),
                path: path.into(),
            };
            assert!(g.apply(&root, request, || true).is_err(), "{path}");
        }
        let matches = g
            .apply(
                &root,
                Request::Search {
                    session: id.clone(),
                    query: "周五".into(),
                    limit: 10,
                },
                || true,
            )
            .unwrap();
        assert_eq!(matches["items"].as_array().unwrap().len(), 1);
        assert_eq!(matches["items"][0]["line"], 2);
        assert!(g
            .apply(&root, create(id, "不允许", "test"), || true)
            .is_err());
        assert!(g
            .apply(
                &root,
                Request::List {
                    session: "expired".into(),
                    limit: 20
                },
                || true
            )
            .is_err());
        assert!(Grant::new(&root, "a".into(), "../x".into(), true).is_err());
        let linked = root.path().join("项目/alias.md");
        fs::hard_link(root.path().join("项目外.md"), linked).unwrap();
        assert!(g
            .apply(
                &root,
                Request::Read {
                    session: id.clone(),
                    path: "alias.md".into()
                },
                || true
            )
            .is_err());
    }
    #[test]
    fn create_authorization_only_publishes_new_files_and_stops_on_replaced_directory() {
        let (_tmp, root, g) = fixture(true);
        let id = &g.access.session;
        for title in [
            "CON",
            ".private",
            "folder/file",
            "../x",
            "bad:record",
            "a.",
            "trailing ",
            "",
        ] {
            assert!(
                g.apply(&root, create(id, title, "hello"), || true).is_err(),
                "{title}"
            );
        }
        assert!(g.apply(&root, create(id, "未授权", "x"), || false).is_err());
        assert!(g.apply(&root, create(id, "空内容", ""), || true).is_err());
        let reply = g.apply(&root, create(id, "交接", "原稿"), || true).unwrap();
        assert_eq!(reply["path"], "交接.md");
        assert_eq!(
            g.apply(&root, create(id, "交接", "覆盖"), || true)
                .unwrap_err()
                .code,
            ErrorCode::NoteAlreadyExists
        );
        assert_eq!(
            fs::read_to_string(root.path().join("项目/交接.md")).unwrap(),
            "原稿"
        );
        fs::rename(root.path().join("项目"), root.path().join("旧项目")).unwrap();
        fs::create_dir(root.path().join("项目")).unwrap();
        assert!(g.apply(&root, create(id, "新库", "no"), || true).is_err());
        assert!(!root.path().join("项目/新库.md").exists());
    }
    #[test]
    fn concurrent_same_name_captures_cannot_overwrite_each_other() {
        let (_tmp, root, g) = fixture(true);
        let barrier = Arc::new(Barrier::new(2));
        std::thread::scope(|scope| {
            let contenders: Vec<_> = ["甲", "乙"]
                .into_iter()
                .map(|body| {
                    let b = barrier.clone();
                    let root = &root;
                    let g = &g;
                    scope.spawn(move || {
                        b.wait();
                        (
                            body,
                            g.apply(root, create(&g.access.session, "会议", body), || true),
                        )
                    })
                })
                .collect();
            let results = contenders
                .into_iter()
                .map(|t| t.join().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(results.iter().filter(|(_, r)| r.is_ok()).count(), 1);
            let saved = fs::read_to_string(root.path().join("项目/会议.md")).unwrap();
            assert_eq!(saved, results.iter().find(|(_, r)| r.is_ok()).unwrap().0);
        });
    }
}
