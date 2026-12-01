use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::WebviewWindow;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows_core::HSTRING;

use super::{AppError, PdfExportOptions, PdfOrientation};

const CHUNK_SIZE: usize = 256 * 1024;
const MAX_PDF_SIZE: usize = 128 * 1024 * 1024;
const MAX_CHUNK_JSON: usize = CHUNK_SIZE * 6 + 1024;

fn print_params(options: PdfExportOptions) -> Value {
    let (width, height) = options.paper.dimensions_inches();
    let (vertical, horizontal) = options.margins_inches();
    json!({
        "generateTaggedPDF": true,
        "generateDocumentOutline": true,
        "transferMode": "ReturnAsStream",
        "printBackground": true,
        "displayHeaderFooter": false,
        "landscape": matches!(options.orientation, PdfOrientation::Landscape),
        "paperWidth": width,
        "paperHeight": height,
        "marginTop": vertical,
        "marginBottom": vertical,
        "marginLeft": horizontal,
        "marginRight": horizontal,
    })
}

fn timeout() -> AppError {
    AppError::internal("PDF 书签生成超时，请重试")
}

fn protocol_failure(method: &str, error: windows_core::Error) -> AppError {
    AppError::internal("WebView2 无法生成带书签的 PDF，请更新 WebView2 后重试")
        .with_details(format!("{method}: 0x{:08X}", error.code().0 as u32))
}

fn call_protocol(
    window: &WebviewWindow,
    method: &'static str,
    params: Value,
    deadline: Instant,
) -> Result<String, AppError> {
    if Instant::now() >= deadline {
        return Err(timeout());
    }
    let (send, reply) = mpsc::channel();
    window
        .with_webview(move |platform| {
            let complete_send = send.clone();
            let complete = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |status, json| {
                    let response = status
                        .map(|()| json)
                        .map_err(|e| protocol_failure(method, e));
                    let _ = complete_send.send(response);
                    Ok(())
                },
            ));
            // These exact native commands are issued only against our hidden print WebView.
            let start = unsafe {
                platform.controller().CoreWebView2().and_then(|webview| {
                    webview.CallDevToolsProtocolMethod(
                        &HSTRING::from(method),
                        &HSTRING::from(params.to_string()),
                        &complete,
                    )
                })
            };
            if let Err(error) = start {
                let _ = send.send(Err(protocol_failure(method, error)));
            }
        })
        .map_err(|_| AppError::internal("无法启动 PDF 书签生成"))?;
    reply
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => timeout(),
            mpsc::RecvTimeoutError::Disconnected => AppError::internal("PDF 书签预览已关闭"),
        })?
}

#[derive(Deserialize)]
struct PrintReply {
    stream: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamChunk {
    data: String,
    #[serde(default)]
    base64_encoded: bool,
    eof: bool,
}

fn stream_error() -> AppError {
    AppError::internal("WebView2 未返回完整的 PDF 书签数据")
}

fn stream_handle(response: &str) -> Result<String, AppError> {
    if response.len() > 4096 {
        return Err(stream_error());
    }
    let PrintReply { stream } = serde_json::from_str(response).map_err(|_| stream_error())?;
    if stream.is_empty() || stream.len() > 256 || !stream.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(stream_error());
    }
    Ok(stream)
}

fn decode_chunk(response: &str) -> Result<(Vec<u8>, bool), AppError> {
    if response.len() > MAX_CHUNK_JSON {
        return Err(stream_error());
    }
    let chunk: StreamChunk = serde_json::from_str(response).map_err(|_| stream_error())?;
    let bytes = if chunk.base64_encoded {
        STANDARD.decode(chunk.data).map_err(|_| stream_error())?
    } else {
        chunk.data.into_bytes()
    };
    if bytes.len() > CHUNK_SIZE || (bytes.is_empty() && !chunk.eof) {
        return Err(stream_error());
    }
    Ok((bytes, chunk.eof))
}

fn save_stream(
    mut sink: impl Write,
    mut read: impl FnMut() -> Result<String, AppError>,
) -> Result<(), AppError> {
    let mut size = 0usize;
    loop {
        let (bytes, eof) = decode_chunk(&read()?)?;
        size += bytes.len();
        if size > MAX_PDF_SIZE {
            return Err(AppError::invalid_argument(
                "带书签的 PDF 超过 128 MiB 大小上限",
            ));
        }
        sink.write_all(&bytes)?;
        if eof {
            return Ok(());
        }
    }
}

pub(super) fn print(
    window: &WebviewWindow,
    output: &Path,
    options: PdfExportOptions,
    deadline: Instant,
) -> Result<(), AppError> {
    let response = call_protocol(window, "Page.printToPDF", print_params(options), deadline)?;
    let stream = stream_handle(&response)?;
    let received = File::create_new(output)
        .map_err(AppError::from)
        .and_then(|file| {
            save_stream(file, || {
                call_protocol(
                    window,
                    "IO.read",
                    json!({ "handle": stream, "size": CHUNK_SIZE }),
                    deadline,
                )
            })
        });
    let closed = call_protocol(window, "IO.close", json!({ "handle": stream }), deadline);
    received?;
    closed?;
    if !contains_skia_outline(&mut File::open(output)?)? {
        return Err(AppError::internal(
            "PDF 未生成书签。请确认文档包含标题，或更新 WebView2 后重试",
        ));
    }
    if Instant::now() >= deadline {
        return Err(timeout());
    }
    Ok(())
}

const INSPECTION_BYTES: usize = 4096;
const XREF_ENTRY_BYTES: u64 = 20;

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|part| part == needle)
}

fn fields(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    bytes
        .split(|byte| byte.is_ascii_whitespace() || *byte == b'>')
        .filter(|part| !part.is_empty())
}

fn number(bytes: &[u8]) -> Option<u64> {
    if bytes.is_empty() || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(bytes).ok()?.parse().ok()
}

fn reference(bytes: &[u8], key: &[u8]) -> Option<u64> {
    let start = find(bytes, key)? + key.len();
    let mut words = fields(bytes.get(start..)?);
    let object = number(words.next()?)?;
    (words.next()? == b"0" && words.next()? == b"R").then_some(object)
}

fn inspect_at(file: &mut File, position: u64, length: u64) -> io::Result<Vec<u8>> {
    let mut bytes = vec![0; length.saturating_sub(position).min(INSPECTION_BYTES as u64) as usize];
    file.seek(SeekFrom::Start(position))?;
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

// Skia's own classic xref table identifies the actual catalog and outline. A
// match in a rendered page stream (or an empty outline) cannot pass this check.
fn outline_objects(file: &mut File, length: u64) -> io::Result<Option<()>> {
    let tail = inspect_at(file, length.saturating_sub(INSPECTION_BYTES as u64), length)?;
    let Some(mark) = tail.windows(11).rposition(|part| part == b"\nstartxref\n") else {
        return Ok(None);
    };
    let mut footer = fields(&tail[mark + 11..]);
    let Some(offset) = footer
        .next()
        .and_then(number)
        .filter(|offset| *offset < length)
    else {
        return Ok(None);
    };
    if footer.next() != Some(b"%%EOF") {
        return Ok(None);
    }
    let Some(trailer) = tail[..mark]
        .windows(9)
        .rposition(|part| part == b"\ntrailer\n")
    else {
        return Ok(None);
    };
    let Some(root) = reference(&tail[trailer..mark], b"/Root ") else {
        return Ok(None);
    };
    let xref = inspect_at(file, offset, length)?;
    let Some(header) = xref.strip_prefix(b"xref\n0 ") else {
        return Ok(None);
    };
    let Some(count_end) = header.iter().position(|byte| *byte == b'\n') else {
        return Ok(None);
    };
    let Some(count) =
        number(&header[..count_end]).filter(|count| *count <= length / XREF_ENTRY_BYTES)
    else {
        return Ok(None);
    };
    let table_start = offset + b"xref\n0 ".len() as u64 + count_end as u64 + 1;
    let mut read_object = |object: u64| -> io::Result<Option<Vec<u8>>> {
        if object == 0 || object >= count {
            return Ok(None);
        }
        let entry_offset = table_start + object * XREF_ENTRY_BYTES;
        let mut entry = [0; XREF_ENTRY_BYTES as usize];
        if entry_offset + XREF_ENTRY_BYTES > length {
            return Ok(None);
        }
        file.seek(SeekFrom::Start(entry_offset))?;
        file.read_exact(&mut entry)?;
        if &entry[10..] != b" 00000 n \n" {
            return Ok(None);
        }
        let Some(at) = number(&entry[..10]).filter(|at| *at < offset) else {
            return Ok(None);
        };
        let bytes = inspect_at(file, at, length)?;
        let prefix = format!("{object} 0 obj\n");
        let Some(body) = bytes.strip_prefix(prefix.as_bytes()) else {
            return Ok(None);
        };
        Ok(find(body, b"\nendobj").map(|end| body[..end].to_vec()))
    };
    let Some(catalog) = read_object(root)? else {
        return Ok(None);
    };
    let Some(outlines) = reference(&catalog, b"/Outlines ").filter(|_| {
        catalog.starts_with(b"<</Type /Catalog\n")
            && reference(&catalog, b"/StructTreeRoot ").is_some()
    }) else {
        return Ok(None);
    };
    let Some(outline) = read_object(outlines)? else {
        return Ok(None);
    };
    Ok(
        (outline.starts_with(b"<</Type /Outlines\n") && reference(&outline, b"/First ").is_some())
            .then_some(()),
    )
}

fn contains_skia_outline(file: &mut File) -> io::Result<bool> {
    let length = file.metadata()?.len();
    Ok(outline_objects(file, length)?.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bookmarks_opt_in_keeps_existing_paper_orientation_margins_and_print_styles() {
        let options: PdfExportOptions = serde_json::from_value(json!({
            "paper": "a5",
            "orientation": "landscape",
            "marginVerticalMm": 8,
            "marginHorizontalMm": 12,
            "includeBookmarks": true,
        }))
        .unwrap();
        assert!(options.include_bookmarks);
        assert_eq!(
            print_params(options),
            json!({
                "generateTaggedPDF": true,
                "generateDocumentOutline": true,
                "transferMode": "ReturnAsStream",
                "printBackground": true,
                "displayHeaderFooter": false,
                "landscape": true,
                "paperWidth": 148.0 / 25.4,
                "paperHeight": 210.0 / 25.4,
                "marginTop": 8.0 / 25.4,
                "marginBottom": 8.0 / 25.4,
                "marginLeft": 12.0 / 25.4,
                "marginRight": 12.0 / 25.4,
            })
        );
    }

    #[test]
    fn stream_collects_bytes_in_order_and_rejects_invalid_or_nonprogressing_chunks() {
        assert_eq!(stream_handle(r#"{"data":"","stream":"1"}"#).unwrap(), "1");
        assert!(stream_handle(r#"{"data":"pretend pdf"}"#).is_err());
        assert!(stream_handle(r#"{"stream":""}"#).is_err());

        let mut output = Vec::new();
        let mut replies = [
            r#"{"data":"%PDF-","eof":false}"#,
            r#"{"data":"AAE=","base64Encoded":true,"eof":false}"#,
            r#"{"data":"","eof":true}"#,
        ]
        .into_iter();
        save_stream(&mut output, || Ok(replies.next().unwrap().to_owned())).unwrap();
        assert_eq!(output, b"%PDF-\x00\x01");

        for invalid in [
            r#"{"data":"","eof":false}"#,
            r#"{"data":"x"}"#,
            r#"{"data":"+???","base64Encoded":true,"eof":true}"#,
        ] {
            assert!(decode_chunk(invalid).is_err());
        }
        let oversized = json!({ "data": "a".repeat(CHUNK_SIZE + 1), "eof":true }).to_string();
        assert!(decode_chunk(&oversized).is_err());
    }

    fn skia_pdf(objects: &[&str]) -> File {
        let mut file = tempfile::tempfile().unwrap();
        let mut bytes = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(bytes.len());
            write!(&mut bytes, "{} 0 obj\n{object}\nendobj\n", index + 1).unwrap();
        }
        let start_xref = bytes.len();
        let size = objects.len() + 1;
        write!(&mut bytes, "xref\n0 {size}\n0000000000 65535 f \n").unwrap();
        for offset in offsets {
            writeln!(&mut bytes, "{offset:010} 00000 n ").unwrap();
        }
        write!(
            &mut bytes,
            "trailer\n<</Size {size}\n/Root 1 0 R>>\nstartxref\n{start_xref}\n%%EOF\n"
        )
        .unwrap();
        file.write_all(&bytes).unwrap();
        file
    }

    #[test]
    fn only_a_referenced_skia_catalog_outline_with_real_entries_passes_the_guard() {
        const BOOKMARKS: &str = "<</Type /Outlines\n/First 3 0 R\n/Count 1>>";
        const ENTRY: &str = "<</Title (Chapter 1)\n/Dest [5 0 R /Fit]>>";
        const CATALOG: &str = "<</Type /Catalog\n/StructTreeRoot 4 0 R\n/Outlines 2 0 R>>";
        const STRUCTURE: &str = "<</Type /StructTreeRoot>>";
        assert!(
            contains_skia_outline(&mut skia_pdf(&[CATALOG, BOOKMARKS, ENTRY, STRUCTURE])).unwrap()
        );
        let no_outline = "<</Type /Catalog\n/StructTreeRoot 4 0 R>>";
        assert!(
            !contains_skia_outline(&mut skia_pdf(&[no_outline, BOOKMARKS, ENTRY, STRUCTURE]))
                .unwrap()
        );
        let fake_key_in_page_stream =
            "<</Length 70>>\nstream\n<</Type /Outlines\n/First 3 0 R>>\nendstream";
        assert!(!contains_skia_outline(&mut skia_pdf(&[
            CATALOG,
            fake_key_in_page_stream,
            ENTRY,
            STRUCTURE
        ]))
        .unwrap());
        let empty_outline = "<</Type /Outlines\n/Count 0>>";
        assert!(
            !contains_skia_outline(&mut skia_pdf(&[CATALOG, empty_outline, ENTRY, STRUCTURE]))
                .unwrap()
        );
    }
}
