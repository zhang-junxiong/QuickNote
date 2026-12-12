//! A conflict selection can only describe existing, reviewed files. Copy names,
//! blob IDs and mutation paths are computed here, never accepted from the UI.
use super::*;
#[cfg(test)]
mod tests;
use crate::services::vault::VAULT_FILE;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Local,
    Remote,
    Both,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    path: String,
    choice: Choice,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Decisions {
    original_revision: String,
    choices: Vec<Selection>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    path: String,
    local_id: Option<String>,
    remote_id: Option<String>,
    local_text: Option<String>,
    remote_text: Option<String>,
    protected: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    path: String,
    choice: Choice,
    copy: Option<String>,
}

fn excerpt(body: Option<&Vec<u8>>) -> Option<String> {
    let bytes = body?;
    if crate::git::payload::known_secret(bytes) {
        return None;
    }
    std::str::from_utf8(bytes)
        .ok()
        .map(|text| text.chars().take(220).collect())
}

pub(super) fn summaries(p: &Prepared) -> Vec<Summary> {
    p.plan
        .conflicts
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let path = &c.path;
            let text = !c.is_binary && i < 60;
            Summary {
                path: path.clone(),
                local_id: p.local_ids.get(path).cloned(),
                remote_id: p.remote.get(path).cloned(),
                local_text: if text {
                    excerpt(p.local.get(path))
                } else {
                    None
                },
                remote_text: if text {
                    excerpt(p.remote_notes.get(path))
                } else {
                    None
                },
                protected: path.eq_ignore_ascii_case(VAULT_FILE),
            }
        })
        .collect()
}

fn copy_path(
    root: &WorkspaceRoot,
    reserved: &mut BTreeSet<String>,
    path: &str,
    id: &str,
) -> Result<String, AppError> {
    let (prefix, name) = path
        .rsplit_once('/')
        .map(|(dir, n)| (format!("{dir}/"), n))
        .unwrap_or_default();
    let name = if prefix.is_empty() { path } else { name };
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) => (s, format!(".{e}")),
        None => (name, String::new()),
    };
    let short: String = stem.chars().take(88).collect();
    let digest: String = id.chars().take(10).collect();
    for index in 0..100 {
        let number = if index == 0 {
            String::new()
        } else {
            format!("-{index}")
        };
        let file = format!("{short}-云端副本-{digest}{number}{ext}");
        if file.encode_utf16().count() > 255 {
            return Err(over_limit());
        }
        let candidate = format!("{prefix}{file}");
        validate_scope(&candidate)?;
        let normalized = candidate.to_uppercase();
        if reserved.contains(&normalized) {
            continue;
        }
        let target = team_files::checked_target(root, &candidate, false)?;
        if target.try_exists()? {
            continue;
        }
        reserved.insert(normalized);
        return Ok(candidate);
    }
    Err(AppError::invalid_argument(
        "无法为冲突副本找到可用的文件名，请先整理同名副本",
    ))
}

pub(super) fn reserved_paths<'a>(paths: impl Iterator<Item = &'a String>) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for path in paths {
        let mut rest = path.as_str();
        loop {
            if !names.insert(rest.to_uppercase()) {
                break;
            }
            let Some((parent, _)) = rest.rsplit_once('/') else {
                break;
            };
            rest = parent;
        }
    }
    names
}

pub(super) struct Sources<'a> {
    pub root: &'a WorkspaceRoot,
    pub local: &'a Files,
    pub remote: &'a Files,
    pub reserved: &'a mut BTreeSet<String>,
}

pub(super) fn apply(
    original: &str,
    decisions: &Decisions,
    plan: &mut TransferPlan,
    sources: Sources<'_>,
) -> Result<(String, Vec<Outcome>), AppError> {
    if original != decisions.original_revision
        || plan.conflicts.is_empty()
        || decisions.choices.len() != plan.conflicts.len()
    {
        return Err(stale());
    }
    let selected: BTreeMap<_, _> = decisions
        .choices
        .iter()
        .map(|s| (&s.path, s.choice))
        .collect();
    if selected.len() != plan.conflicts.len() {
        return Err(stale());
    }
    let mut results = Vec::new();
    for conflict in &plan.conflicts {
        let path = &conflict.path;
        let &choice = selected.get(path).ok_or_else(stale)?;
        if path.eq_ignore_ascii_case(VAULT_FILE) {
            return Err(AppError::invalid_argument(
                "保险库冲突需要单独处理，不能按普通笔记覆盖或复制",
            ));
        }
        let local = sources.local.get(path);
        let remote = sources.remote.get(path);
        if local == remote {
            return Err(stale());
        }
        let mut copy = None;
        match choice {
            Choice::Local => {
                plan.upload.insert(path.clone(), local.cloned());
            }
            Choice::Remote => {
                plan.download.insert(path.clone(), remote.cloned());
                if let Some(id) = remote {
                    plan.next.insert(path.clone(), id.clone());
                } else {
                    plan.next.remove(path);
                }
            }
            Choice::Both => {
                // A deleted side has no second version. The UI offers explicitly
                // restoring the changed file, or accepting the deletion.
                let (Some(a), Some(b)) = (local, remote) else {
                    return Err(stale());
                };
                let duplicate = copy_path(sources.root, sources.reserved, path, b)?;
                plan.upload.insert(path.clone(), Some(a.clone()));
                plan.upload.insert(duplicate.clone(), Some(b.clone()));
                plan.download.insert(duplicate.clone(), Some(b.clone()));
                plan.next.insert(duplicate.clone(), b.clone());
                copy = Some(duplicate);
            }
        }
        results.push(Outcome {
            path: path.clone(),
            choice,
            copy,
        });
    }
    plan.conflicts.clear();
    if plan.next.len() > MAX_FILES {
        return Err(over_limit());
    }
    validate_managed_paths(plan.next.keys().map(String::as_str))?;
    serialized_state(&plan.next)?;
    // Include generated filenames and the exact mutations, so a changed collision
    // or a changed choice invalidates confirmation even if the base revision is unchanged.
    let review =
        serde_json::to_vec(&(original, &results, &plan.upload, &plan.download, &plan.next))
            .map_err(|_| invalid_state())?;
    Ok((crate::services::notes::revision_of(&review), results))
}
