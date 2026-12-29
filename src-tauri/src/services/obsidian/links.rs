use super::{invalid, Preview};
use crate::domain::error::AppError;
use crate::services::notes::is_markdown;
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};
use std::collections::HashMap;
use std::path::Path;

// Keep international file names readable when editing Markdown source.
fn encode(text: &str) -> String {
    let mut value = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_ascii() && !(ch.is_ascii_alphanumeric() || "-._~/".contains(ch)) {
            value.push_str(&format!("%{:02X}", ch as u8));
        } else {
            value.push(ch);
        }
    }
    value
}
const MAX_LINKS: usize = 100_000;

// An ambiguous short name must never fall back to the first scan result.
#[derive(Default)]
pub(super) struct Catalog<'a> {
    full: HashMap<String, Option<&'a str>>,
    short: HashMap<String, Option<&'a str>>,
}
fn add<'a>(map: &mut HashMap<String, Option<&'a str>>, key: &str, path: &'a str) {
    map.entry(key.to_lowercase())
        .and_modify(|value| {
            if *value != Some(path) {
                *value = None;
            }
        })
        .or_insert(Some(path));
}

fn relative(base: &str, target: &str) -> Option<String> {
    if target.starts_with('/') || target.contains([':', '\\']) {
        return None;
    }
    let mut parts: Vec<_> = base.split('/').collect();
    parts.pop();
    for item in target.split('/') {
        match item {
            "" | "." => continue,
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(item),
        }
    }
    Some(parts.join("/"))
}

impl<'a> Catalog<'a> {
    pub(super) fn new(paths: impl Iterator<Item = &'a String>) -> Self {
        let mut index = Self::default();
        for entry in paths {
            let path = entry.as_str();
            for key in std::iter::once(path)
                .chain(is_markdown(path).then(|| path.rsplit_once('.').unwrap().0))
            {
                add(&mut index.full, key, path);
                if let Some((_, name)) = key.rsplit_once('/') {
                    add(&mut index.short, name, path)
                } else {
                    add(&mut index.short, key, path)
                }
            }
        }
        index
    }

    fn resolve(&self, source: &'a str, target: &str, wiki: bool) -> Result<&'a str, &'static str> {
        if target.is_empty() {
            return Ok(source);
        }
        let lookup = |text: &str| -> Option<Option<&'a str>> {
            if text.starts_with('/') || text.contains([':', '\\']) {
                return None;
            }
            if !wiki || text.starts_with("./") || text.starts_with("../") {
                let resolved = relative(source, text)?;
                return self.full.get(&resolved.to_lowercase()).copied();
            }
            if !text.contains('/') {
                return self.short.get(&text.to_lowercase()).copied();
            }
            self.full.get(&text.to_lowercase()).copied()
        };
        let decoded = percent_decode_str(target)
            .decode_utf8()
            .map_err(|_| "链接编码无效")?;
        let found = if wiki {
            lookup(target).or_else(|| lookup(&decoded))
        } else {
            lookup(&decoded)
        };
        found
            .ok_or("未找到目标或路径不在导入范围内")?
            .ok_or("同名目标不唯一，请指定完整路径")
    }
}

fn href(source: &str, path: &str, anchor: &str) -> String {
    let mut parent: Vec<_> = source.split('/').collect();
    parent.pop();
    let target: Vec<_> = path.split('/').collect();
    let common = parent
        .iter()
        .zip(&target)
        .take_while(|(a, b)| a == b)
        .count()
        .min(target.len() - 1);
    let mut out = "../".repeat(parent.len() - common);
    out.push_str(&encode(&target[common..].join("/")));
    if !anchor.is_empty() {
        out.push('#');
        out.push_str(&encode(&percent_decode_str(anchor).decode_utf8_lossy()));
    }
    out
}

fn label(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        if matches!(
            ch,
            '[' | ']' | '\\' | '*' | '_' | '<' | '>' | '|' | '\u{60}' | '~'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn image(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp"
    )
}

fn options() -> Options {
    Options::ENABLE_WIKILINKS
        | Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_MATH
}
pub(crate) fn unconverted(markdown: &str) -> bool {
    markdown.contains("[[")
        && Parser::new_ext(markdown, options()).any(|event| {
            matches!(
                event,
                Event::Start(
                    Tag::Image {
                        link_type: LinkType::WikiLink { .. },
                        ..
                    } | Tag::Link {
                        link_type: LinkType::WikiLink { .. },
                        ..
                    }
                )
            )
        })
}

pub(super) fn rewrite<'a>(
    source: &'a str,
    markdown: &str,
    index: &Catalog<'a>,
    plan: &mut Preview,
) -> Result<String, AppError> {
    let opts = options();
    let mut output = String::with_capacity(markdown.len());
    let mut cursor = 0;
    let mut line = 1;
    let mut scanned = 0;
    for (event, range) in Parser::new_ext(markdown, opts).into_offset_iter() {
        let (ty, url, embedded) = match event {
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                ..
            }) => (link_type, dest_url, false),
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                ..
            }) => (link_type, dest_url, true),
            _ => continue,
        };
        if range.start < cursor || range.start < scanned {
            continue;
        }
        plan.checked += 1;
        if plan.checked > MAX_LINKS {
            return Err(invalid("超过 10 万条链接，请分批导入"));
        }
        line += markdown[scanned..range.start]
            .bytes()
            .filter(|b| *b == b'\n')
            .count();
        scanned = range.start;
        let wiki = matches!(ty, LinkType::WikiLink { .. });
        let original = &markdown[range.clone()];
        let mut warning = |reason: &str| {
            plan.warnings
                .push(format!("{source} · 第 {line} 行 · {reason}"));
        };
        if !wiki {
            let path = url.split(['#', '?']).next().unwrap_or("");
            if path.is_empty()
                || path.contains("://")
                || path.starts_with("mailto:")
                || path.starts_with("data:")
            {
                continue;
            }
            if let Err(reason) = index.resolve(source, path, false) {
                warning(reason);
            }
            continue;
        }
        if original.len() > 4096 || original.contains(['\n', '\r']) {
            warning("复杂链接未转换");
            continue;
        }
        let Some(body) = original
            .strip_prefix(if embedded { "![[" } else { "[[" })
            .and_then(|s| s.strip_suffix("]]"))
        else {
            warning("复杂链接未转换");
            continue;
        };
        let (raw, alias) = body.split_once('|').map_or((body, ""), |(raw, alias)| {
            (raw.trim_end_matches('\\'), alias.trim())
        });
        let (name, anchor) = raw.split_once('#').unwrap_or((raw, ""));
        let name = name.trim();
        if anchor.starts_with('^') || anchor.contains('#') || (name.is_empty() && anchor.is_empty())
        {
            warning("块引用或多级标题保留原语法");
            continue;
        }
        let path = match index.resolve(source, name, true) {
            Ok(path) => path,
            Err(reason) => {
                warning(reason);
                continue;
            }
        };
        let inline = embedded && image(path);
        if embedded && !inline {
            warning("嵌入内容已改为可点击的文件链接");
        }
        let sized =
            inline && !alias.is_empty() && alias.split('x').all(|n| n.parse::<u32>().is_ok());
        if sized {
            warning("图片已保留，未应用原尺寸参数");
        }
        let display = if alias.is_empty() || sized {
            raw.trim()
        } else {
            alias
        };
        let link = format!(
            "{}[{}]({})",
            if inline { "!" } else { "" },
            label(display),
            href(source, path, anchor.trim())
        );
        output.push_str(&markdown[cursor..range.start]);
        output.push_str(&link);
        if output.len() > super::MAX_NOTE {
            return Err(invalid("链接转换后笔记过大，请分段后重试"));
        }
        cursor = range.end;
        plan.converted += 1;
        if plan.examples.len() < 8 {
            plan.examples
                .push(format!("{source} · {original} → {link}"));
        }
    }
    output.push_str(&markdown[cursor..]);
    if output.len() > super::MAX_NOTE {
        return Err(invalid("链接转换后笔记超过 8 MiB"));
    }
    Ok(output)
}
