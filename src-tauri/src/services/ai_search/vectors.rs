//! Local vector reuse is always intersected with freshly authorized snippets.
//! Only the explicitly reviewed batch can be sent for embedding.
use super::{
    corpus_revision, embedding_chunks, read_state, valid_vector, write_state, Corpus, INDEX_FILE,
};
use crate::domain::error::AppError;
use crate::services::ai_runtime::{EMBEDDING_DIMENSIONS, EMBEDDING_MODEL};
use crate::services::notes::revision_of;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, path::Path};

const BATCH: usize = 128;
const VERSION: u32 = 2;

// The prior format binds all vectors to a single corpus. Import it only when
// the complete corpus matches, preserving the original 128-entry ordering.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Legacy {
    version: u32,
    workspace_id: String,
    corpus_revision: String,
    model: String,
    dimensions: usize,
    vectors: Vec<Vec<f32>>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Saved {
    version: u32,
    workspace_id: String,
    scope: String,
    model: String,
    dimensions: usize,
    // 4096 x 256 little endian f32s fit within the existing 8 MiB state limit.
    fragments: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum DiskIndex {
    Current(Saved),
    Old(Legacy),
}

pub struct VectorPlan {
    pub revision: String,
    pub paths: Vec<String>,
    pub inputs: Vec<String>,
    pub indexed: usize,
    pub total: usize,
    pub(super) vectors: Vec<Option<Vec<f32>>>,
    keys: Vec<String>,
    pending: Vec<usize>,
    workspace: String,
    model: String,
    scope: String,
}

fn decode(encoded: &str, dimensions: usize) -> Option<Vec<f32>> {
    if encoded.len() > 4 * dimensions * 2 {
        return None;
    }
    let data = STANDARD.decode(encoded).ok()?;
    if data.len() != dimensions * 4 {
        return None;
    }
    let vector: Vec<f32> = data
        .as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(f32::from_le_bytes)
        .collect();
    valid_vector(&vector, dimensions).then_some(vector)
}

fn supported(model: &str, dimensions: usize) -> bool {
    (1..=super::MAX_VECTOR_DIMENSIONS).contains(&dimensions)
        && (model != EMBEDDING_MODEL || dimensions == EMBEDDING_DIMENSIONS)
}

pub fn vector_plan(local: &Path, workspace: &str, corpus: &Corpus, model: &str) -> VectorPlan {
    let chunks = embedding_chunks(corpus);
    let keys: Vec<String> = chunks
        .iter()
        .map(|c| {
            revision_of(
                &json!([
                    c.kind,
                    c.relative_path,
                    c.wiki_root,
                    c.wiki_document,
                    c.text
                ])
                .to_string()
                .into_bytes(),
            )
        })
        .collect();
    let mut vectors = vec![None; keys.len()];
    match read_state::<DiskIndex>(local, INDEX_FILE) {
        Ok(Some(DiskIndex::Current(cache)))
            if cache.version == VERSION
                && cache.workspace_id == workspace
                && cache.scope == corpus.index_scope
                && cache.model == model
                && supported(model, cache.dimensions) =>
        {
            for (i, k) in keys.iter().enumerate() {
                vectors[i] = cache
                    .fragments
                    .get(k)
                    .and_then(|s| decode(s, cache.dimensions));
            }
        }
        Ok(Some(DiskIndex::Old(old)))
            if old.version == 1
                && old.workspace_id == workspace
                && old.model == model
                && supported(model, old.dimensions)
                && old.corpus_revision == corpus_revision(corpus)
                && old.vectors.len() == keys.len().min(BATCH) =>
        {
            for (dest, vector) in vectors.iter_mut().zip(old.vectors) {
                if valid_vector(&vector, old.dimensions) {
                    *dest = Some(vector);
                }
            }
        }
        Err(_) => log::warn!("语义索引不可用，可在 AI 设置中重新生成"),
        _ => {}
    }
    let indexed = vectors.iter().flatten().count();
    let pending: Vec<usize> = vectors
        .iter()
        .enumerate()
        .filter_map(|(i, v)| v.is_none().then_some(i))
        .take(BATCH)
        .collect();
    let revision = revision_of(
        json!([workspace, model, corpus.index_scope, keys, pending])
            .to_string()
            .as_bytes(),
    );
    VectorPlan {
        revision,
        indexed,
        total: keys.len(),
        paths: pending
            .iter()
            .map(|&i| chunks[i].relative_path.clone())
            .collect(),
        inputs: pending.iter().map(|&i| chunks[i].text.clone()).collect(),
        keys,
        pending,
        vectors,
        workspace: workspace.into(),
        model: model.into(),
        scope: corpus.index_scope.clone(),
    }
}

impl VectorPlan {
    pub fn save(mut self, local: &Path, added: Vec<Vec<f32>>) -> Result<usize, AppError> {
        if added.is_empty() || self.pending.len() != added.len() {
            return Err(AppError::invalid_argument("新增向量数量与已确认的计划不符"));
        }
        let dimensions = added[0].len();
        for (i, vector) in self.pending.into_iter().zip(added) {
            self.vectors[i] = Some(vector);
        }
        let mut fragments = BTreeMap::new();
        let mut count = 0;
        for (key, vector) in self.keys.into_iter().zip(self.vectors) {
            let Some(vector) = vector else { continue };
            if !supported(&self.model, dimensions) || !valid_vector(&vector, dimensions) {
                return Err(AppError::invalid_argument("语义索引向量尺寸或数值无效"));
            }
            let bytes: Vec<u8> = vector.into_iter().flat_map(f32::to_le_bytes).collect();
            fragments.insert(key, STANDARD.encode(bytes));
            count += 1;
        }
        write_state(
            local,
            INDEX_FILE,
            &Saved {
                version: VERSION,
                workspace_id: self.workspace,
                scope: self.scope,
                model: self.model,
                dimensions,
                fragments,
            },
        )?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::ai_search::{Chunk, EvidenceKind};
    #[test]
    fn partial_reuse_is_scoped_and_does_not_resend_unchanged_content() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("vectors");
        let mut corpus = Corpus {
            index_scope: "scope-one".into(),
            ..Default::default()
        };
        for i in 0..150 {
            corpus.chunks.push(Chunk {
                kind: EvidenceKind::Note,
                relative_path: format!("{i}.md"),
                wiki_root: None,
                wiki_document: None,
                title: "记录".into(),
                revision: "1".into(),
                line_start: 1,
                line_end: 2,
                text: format!("片段{i}"),
            });
        }
        let plan = vector_plan(&local, "ws", &corpus, "model");
        assert_eq!((plan.total, plan.indexed, plan.inputs.len()), (150, 0, 128));
        plan.save(&local, vec![vec![1., 0.]; 128]).unwrap();
        corpus.chunks[145].text.push('新');
        let more = vector_plan(&local, "ws", &corpus, "model");
        assert_eq!((more.indexed, more.inputs.len()), (128, 22));
        assert_eq!(more.save(&local, vec![vec![0., 1.]; 22]).unwrap(), 150);
        corpus.chunks[1].text = "新文本".into();
        let next = vector_plan(&local, "ws", &corpus, "model");
        assert_eq!(next.indexed, 149);
        assert_eq!(next.inputs, ["新文本"]);
        assert_eq!(vector_plan(&local, "other", &corpus, "model").indexed, 0);
        assert_eq!(vector_plan(&local, "ws", &corpus, "another").indexed, 0);
        corpus.index_scope = "scope-two".into();
        assert_eq!(vector_plan(&local, "ws", &corpus, "model").indexed, 0);
    }
}
