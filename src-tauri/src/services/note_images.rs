use std::collections::HashSet;
use std::ops::Range;
use std::path::Path;
use std::sync::LazyLock;

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};
use regex::{Captures, Regex};

use crate::security::assets::is_allowed_image_extension;

// Find one-line tags with their quoted values intact. Only the stricter parser below may
// turn these tags into attachment references.
static RAW_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<img(?:[ \t]+(?:[^"'<>\r\n]|"[^"\r\n]*"|'[^'\r\n]*')*)?[ \t]*/?>"#)
        .expect("image tag pattern")
});
static ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)^[ \t]+(src|alt|title|width)[ \t]*=[ \t]*(?:"([^"\r\n\x00]*)"|'([^'\r\n\x00]*)')"#,
    )
    .expect("image attribute pattern")
});
static ENTITY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)&(?:[a-z][a-z0-9]{1,31}|#[0-9]{1,8}|#x[0-9a-f]{1,8});")
        .expect("entity pattern")
});
static WIDTH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^([0-9]+)(?:px)?$").expect("width pattern"));
const IMAGE_MARKER: &str = "\u{1f}";

pub(crate) struct ImageSource {
    pub range: Range<usize>,
    pub url: String,
}

pub(crate) enum AssetLink<'a> {
    Markdown(&'a str),
    Image(ImageSource),
}

fn reference_image_source(content: &str, span: Range<usize>, dest: &str) -> Option<ImageSource> {
    let url = image_path(dest)?;
    let raw = content.get(span.clone())?;

    // The parser has already matched the reference and validated the definition. Locate
    // its original path so label, angle brackets, title, and line endings stay intact.
    let mut escaped = false;
    let label_end = raw.bytes().position(|byte| {
        let ends_label = byte == b']' && !escaped;
        escaped = byte == b'\\' && !escaped;
        ends_label
    })?;
    let rest = raw.get(label_end + 1..)?.strip_prefix(':')?;
    let mut target = rest.trim_start_matches(|character: char| character.is_ascii_whitespace());
    if rest[..rest.len() - target.len()].contains(['\r', '\n']) {
        // The location after an optional line break can still be inside a quote.
        target = target.trim_start_matches([' ', '\t', '>']);
    }
    let start = span.end - target.len();
    let range = if let Some(after_angle) = target.strip_prefix('<') {
        start + 1..start + 1 + after_angle.find('>')?
    } else {
        let length = target
            .find(|character| character <= ' ')
            .unwrap_or(target.len());
        start..start + length
    };
    (!range.is_empty()).then_some(ImageSource { range, url })
}

fn decode_entities(value: &str) -> String {
    ENTITY
        .replace_all(value, |captures: &Captures<'_>| {
            let entity = captures.get(0).expect("entity match").as_str();
            // An isolated entity is a single CommonMark text token. Use the existing
            // entity table to match the editor without interpreting other Markdown syntax.
            Parser::new(entity)
                .filter_map(|event| match event {
                    Event::Text(text) => Some(text.into_string()),
                    _ => None,
                })
                .collect::<String>()
        })
        .into_owned()
}

fn image_path(value: &str) -> Option<String> {
    let mut path = value.trim();
    while let Some(local) = path.strip_prefix("./") {
        path = local;
    }
    let is_relative = |value: &str| {
        !value
            .chars()
            .any(|c| c.is_control() || "\\<>:\"|?*".contains(c))
            && value.split('/').all(|part| !part.is_empty() && part != ".")
    };
    for (index, &byte) in path.as_bytes().iter().enumerate() {
        if byte != b'%' {
            continue;
        }
        let digits = path.as_bytes().get(index + 1..index + 3)?;
        if !digits.iter().all(u8::is_ascii_hexdigit)
            || digits.eq_ignore_ascii_case(b"2f")
            || digits.eq_ignore_ascii_case(b"5c")
        {
            return None;
        }
    }
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .ok()?;
    let extension = Path::new(decoded.as_ref())
        .extension()?
        .to_str()?
        .to_ascii_lowercase();
    (is_relative(path) && is_relative(&decoded) && is_allowed_image_extension(&extension))
        .then(|| path.replace('#', "%23"))
}

fn parse_tag(tag: &str, start: usize) -> Option<ImageSource> {
    if !tag.get(..4)?.eq_ignore_ascii_case("<img") {
        return None;
    }
    let mut cursor = 4;
    let mut seen = 0;
    let mut source = None;
    while let Some(captures) = ATTRIBUTE.captures(&tag[cursor..]) {
        let name = captures.get(1)?.as_str().to_ascii_lowercase();
        let value = captures.get(2).or_else(|| captures.get(3))?;
        let bit = match name.as_str() {
            "src" => {
                source = Some(ImageSource {
                    range: (start + cursor + value.start())..(start + cursor + value.end()),
                    url: image_path(&decode_entities(value.as_str()))?,
                });
                1
            }
            "width" => {
                let raw = decode_entities(value.as_str());
                let width: u32 = WIDTH.captures(&raw)?.get(1)?.as_str().parse().ok()?;
                if !(1..=4096).contains(&width) {
                    return None;
                }
                2
            }
            "alt" => 4,
            "title" => 8,
            _ => return None,
        };
        if seen & bit != 0 {
            return None;
        }
        seen |= bit;
        cursor += captures.get(0)?.end();
    }
    matches!(tag[cursor..].trim_start_matches([' ', '\t']), ">" | "/>")
        .then_some(source)
        .flatten()
}

pub(crate) fn raw_image_tags(content: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    RAW_TAG.find_iter(content).map(|found| found.range())
}

fn is_standalone(content: &str, range: &Range<usize>) -> bool {
    let tail = content[range.end..].trim_start_matches([' ', '\t', '\r']);
    if !tail.is_empty() && !tail.starts_with('\n') {
        return false;
    }
    let prefix = content[..range.start]
        .rsplit('\n')
        .next()
        .unwrap_or_default();
    prefix.bytes().all(|byte| {
        matches!(
            byte,
            b' ' | b'\t' | b'>' | b'+' | b'-' | b'*' | b'.' | b')' | b'0'..=b'9'
        )
    })
}

/// Recognize only well-formed tags in Markdown, preserving their exact source ranges.
/// CommonMark treats a standalone HTML tag as the start of a raw block. Mask only these
/// candidates with inert text of the same byte length so parsing can still see following
/// Markdown. The resulting token context excludes code and unrelated raw HTML.
pub(crate) fn visit_asset_links<E>(
    content: &str,
    options: Options,
    mut visit: impl FnMut(AssetLink<'_>) -> Result<(), E>,
) -> Result<(), E> {
    visit_links(content, options, false, |link, _, _| visit(link))
}

/// Image path replacements and ranges of actual inline links for external import.
pub(crate) fn import_sources(
    content: &str,
    options: Options,
) -> (Vec<ImageSource>, Vec<Range<usize>>) {
    let mut images = Vec::new();
    let mut inline_links = Vec::new();
    let Ok::<(), std::convert::Infallible>(()) =
        visit_links(content, options, true, |link, inline, _| {
            match link {
                AssetLink::Image(image) => images.push(image),
                AssetLink::Markdown(_) => inline_links.extend(inline),
            }
            Ok(())
        });
    (images, inline_links)
}

/// All rendered image occurrences, including references and validated HTML images.
pub(crate) fn image_occurrences(content: &str) -> Vec<ImageSource> {
    let mut images = Vec::new();
    let Ok::<(), std::convert::Infallible>(()) = visit_links(
        content,
        Options::ENABLE_GFM | Options::ENABLE_TABLES,
        false,
        |link, _, occurrence| {
            if let Some(range) = occurrence {
                let url = match link {
                    AssetLink::Markdown(url) => url.to_owned(),
                    AssetLink::Image(source) => source.url,
                };
                images.push(ImageSource { range, url });
            }
            Ok(())
        },
    );
    images
}

fn visit_links<E>(
    content: &str,
    options: Options,
    for_import: bool,
    mut visit: impl FnMut(AssetLink<'_>, Option<Range<usize>>, Option<Range<usize>>) -> Result<(), E>,
) -> Result<(), E> {
    let mut masked = None;
    let mut standalone = Vec::new();
    for range in raw_image_tags(content).filter(|range| is_standalone(content, range)) {
        if let Some(image) = parse_tag(&content[range.clone()], range.start) {
            let text = masked.get_or_insert_with(|| content.to_owned());
            text.replace_range(range.clone(), &IMAGE_MARKER.repeat(range.len()));
            standalone.push((range, image));
        }
    }
    let mut standalone = standalone.into_iter().peekable();
    let source = masked.as_deref().unwrap_or(content);
    let mut literal_depth = 0usize;
    let mut image_depth = 0usize;
    let mut seen_definitions = HashSet::new();
    let mut events = Parser::new_ext(source, options).into_offset_iter();
    while let Some((event, range)) = events.next() {
        match event {
            Event::Start(tag @ (Tag::Link { .. } | Tag::Image { .. })) => {
                let is_image = matches!(tag, Tag::Image { .. });
                let (link_type, dest_url, id) = match tag {
                    Tag::Link {
                        link_type,
                        dest_url,
                        id,
                        ..
                    }
                    | Tag::Image {
                        link_type,
                        dest_url,
                        id,
                        ..
                    } => (link_type, dest_url, id),
                    _ => unreachable!("matched Markdown link or image"),
                };
                let importable = for_import && image_depth == 0;
                if importable
                    && is_image
                    && matches!(
                        link_type,
                        LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
                    )
                {
                    if let Some(definition) = events.reference_definitions().get(id.as_ref()) {
                        if seen_definitions.insert(definition.span.start) {
                            if let Some(image) = reference_image_source(
                                content,
                                definition.span.clone(),
                                &definition.dest,
                            ) {
                                visit(AssetLink::Image(image), None, None)?;
                            }
                        }
                    }
                }
                // A masked tag is never a genuine Markdown destination, even after `](`.
                if !dest_url.contains(IMAGE_MARKER) {
                    let inline =
                        (importable && link_type == LinkType::Inline).then(|| range.clone());
                    visit(
                        AssetLink::Markdown(dest_url.as_ref()),
                        inline,
                        (is_image && image_depth == 0).then_some(range),
                    )?;
                }
                literal_depth += 1;
                image_depth += usize::from(is_image);
            }
            Event::Start(Tag::CodeBlock(_) | Tag::MetadataBlock(_)) => literal_depth += 1,
            Event::End(TagEnd::Image) => {
                literal_depth -= 1;
                image_depth -= 1;
            }
            Event::End(TagEnd::Link | TagEnd::CodeBlock | TagEnd::MetadataBlock(_)) => {
                literal_depth -= 1;
            }
            Event::InlineHtml(_) if literal_depth == 0 => {
                if let Some(image) = parse_tag(&content[range.clone()], range.start) {
                    visit(AssetLink::Image(image), None, Some(range))?;
                }
            }
            Event::Text(_) if literal_depth == 0 => {
                while standalone
                    .peek()
                    .is_some_and(|(tag, _)| tag.end <= range.end)
                {
                    let (tag, image) = standalone.next().expect("checked candidate");
                    if tag.start >= range.start {
                        visit(AssetLink::Image(image), None, Some(tag))?;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}
