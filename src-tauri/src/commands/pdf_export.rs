use serde::Deserialize;
#[cfg(windows)]
use tauri::Manager;
use tauri::{AppHandle, WebviewWindow};

use crate::domain::error::AppError;

const MM_PER_INCH: f64 = 25.4;

#[cfg(windows)]
#[path = "pdf_export/bookmarks.rs"]
mod bookmarks;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PdfPaper {
    A4,
    A5,
    Letter,
}

impl PdfPaper {
    fn dimensions_inches(self) -> (f64, f64) {
        match self {
            Self::A4 => (210.0 / MM_PER_INCH, 297.0 / MM_PER_INCH),
            Self::A5 => (148.0 / MM_PER_INCH, 210.0 / MM_PER_INCH),
            Self::Letter => (8.5, 11.0),
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PdfOrientation {
    Portrait,
    Landscape,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportOptions {
    paper: PdfPaper,
    orientation: PdfOrientation,
    margin_vertical_mm: f64,
    margin_horizontal_mm: f64,
    #[serde(default)]
    include_bookmarks: bool,
}

impl Default for PdfExportOptions {
    fn default() -> Self {
        Self {
            paper: PdfPaper::A4,
            orientation: PdfOrientation::Portrait,
            margin_vertical_mm: 16.0,
            margin_horizontal_mm: 18.0,
            include_bookmarks: false,
        }
    }
}

impl PdfExportOptions {
    fn validate(self) -> Result<Self, AppError> {
        let valid = 0.0..=40.0;
        if !valid.contains(&self.margin_vertical_mm) || !valid.contains(&self.margin_horizontal_mm)
        {
            return Err(AppError::invalid_argument(
                "PDF 页边距必须在 0 至 40 毫米之间",
            ));
        }
        Ok(self)
    }

    fn margins_inches(self) -> (f64, f64) {
        (
            self.margin_vertical_mm / MM_PER_INCH,
            self.margin_horizontal_mm / MM_PER_INCH,
        )
    }

    #[cfg(windows)]
    fn print_page_css(self) -> String {
        let paper = match self.paper {
            PdfPaper::A4 => "A4",
            PdfPaper::A5 => "A5",
            PdfPaper::Letter => "letter",
        };
        let orientation = match self.orientation {
            PdfOrientation::Portrait => "portrait",
            PdfOrientation::Landscape => "landscape",
        };
        format!(
            "<style>@media print {{ @page {{ size: {paper} {orientation}; margin: {}mm {}mm; }} }}</style>",
            self.margin_vertical_mm, self.margin_horizontal_mm,
        )
    }
}

#[tauri::command]
pub async fn pdf_export(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    html: String,
    options: Option<PdfExportOptions>,
) -> Result<Option<String>, AppError> {
    #[cfg(windows)]
    {
        let options = options.unwrap_or_default().validate()?;
        crate::services::background::run_blocking("pdf_export", move || {
            windows_pdf::export(app, window, title, html, options)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window, title, html, options);
        Err(AppError::invalid_argument("仅 Windows 支持导出 PDF"))
    }
}

#[tauri::command]
pub async fn document_print(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    html: String,
    options: Option<PdfExportOptions>,
) -> Result<(), AppError> {
    #[cfg(windows)]
    {
        if window.label() != "main" && !window.label().starts_with("external-") {
            return Err(AppError::invalid_argument("请从笔记编辑窗口打开打印"));
        }
        ensure_print_not_quitting(&app)?;
        let options = options.unwrap_or_default().validate()?;
        crate::services::background::run_blocking("document_print", move || {
            windows_pdf::open_document_print(app, window, title, html, options)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, window, title, html, options);
        Err(AppError::invalid_argument("仅 Windows 支持打印笔记"))
    }
}

#[cfg(windows)]
fn ensure_print_not_quitting(app: &AppHandle) -> Result<(), AppError> {
    if app.state::<crate::state::AppState>().quit.is_active() {
        return Err(AppError::invalid_argument("程序正在退出，已取消打印"));
    }
    Ok(())
}

#[cfg(windows)]
mod windows_pdf {
    use std::cell::{Cell, RefCell};
    use std::fs::{self, OpenOptions};
    use std::io::Read;
    use std::path::{Path, PathBuf};
    use std::rc::Rc;
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant, SystemTime};

    use tauri::webview::{NewWindowResponse, PlatformWebview};
    use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
    use tauri_plugin_dialog::DialogExt;
    use url::Url;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Environment6, ICoreWebView2_16, ICoreWebView2_7,
        COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    };
    use webview2_com::{
        CoTaskMemPWSTR, NavigationCompletedEventHandler, NavigationStartingEventHandler,
        PrintToPdfCompletedHandler, WebResourceRequestedEventHandler,
    };
    use windows_core::{w, Interface, HSTRING, PWSTR};

    use super::{bookmarks, ensure_print_not_quitting, AppError, PdfExportOptions, PdfOrientation};
    use crate::commands::document_export::{
        export_filename, validate_export_destination, MAX_EXPORT_HTML_BYTES,
    };
    use crate::filesystem::paths::display_path;

    const PRINT_TIMEOUT: Duration = Duration::from_secs(45);
    const PDF_POLICY: &str = "<meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">";
    static EXPORTING: Mutex<()> = Mutex::new(());
    static PRINT_OWNERS: Mutex<Vec<String>> = Mutex::new(Vec::new());

    struct PrintReservation(String);

    impl PrintReservation {
        fn acquire(owner: &str) -> Result<Self, AppError> {
            let mut owners = PRINT_OWNERS
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if owners.iter().any(|current| current == owner) {
                return Err(AppError::invalid_argument("请先关闭当前窗口的打印预览"));
            }
            owners.push(owner.to_owned());
            Ok(Self(owner.to_owned()))
        }
    }

    impl Drop for PrintReservation {
        fn drop(&mut self) {
            PRINT_OWNERS
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .retain(|owner| owner != &self.0);
        }
    }

    struct PreviewWindow(WebviewWindow);

    impl Drop for PreviewWindow {
        fn drop(&mut self) {
            let _ = self.0.destroy();
        }
    }

    #[derive(Debug, PartialEq, Eq)]
    struct OutputStamp {
        bytes: u64,
        modified: SystemTime,
        created: SystemTime,
    }

    fn destination_stamp(path: &Path) -> Result<Option<OutputStamp>, AppError> {
        match fs::symlink_metadata(path) {
            Ok(metadata) => Ok(Some(OutputStamp {
                bytes: metadata.len(),
                modified: metadata.modified()?,
                created: metadata.created()?,
            })),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn selected_path(
        app: &AppHandle,
        window: &WebviewWindow,
        title: &str,
    ) -> Result<Option<PathBuf>, AppError> {
        if cfg!(debug_assertions) {
            if let Some(target) = std::env::var_os("QUICKNOTE_TEST_EXPORT_PDF") {
                return Ok(Some(PathBuf::from(target)));
            }
        }
        let selected = app
            .dialog()
            .file()
            .set_title("导出笔记为 PDF")
            .set_file_name(export_filename(title, "pdf"))
            .add_filter("PDF 文档", &["pdf"])
            .set_parent(window)
            .blocking_save_file();
        selected
            .map(|path| {
                path.into_path()
                    .map_err(|_| AppError::invalid_argument("请选择有效的本地 PDF 保存位置"))
            })
            .transpose()
    }

    fn secured_html(html: &str) -> Result<String, AppError> {
        if html.trim().is_empty() || html.len() > MAX_EXPORT_HTML_BYTES || html.contains('\0') {
            return Err(AppError::invalid_argument(
                "文档内容为空或超过 PDF 导出大小上限",
            ));
        }
        // The renderer supplies a full HTML document. Put the offline policy before any page resources.
        let beginning = &html.as_bytes()[..html.len().min(1024)];
        let Some(head) = beginning
            .windows(6)
            .position(|tag| tag.eq_ignore_ascii_case(b"<head>"))
        else {
            return Err(AppError::invalid_argument("PDF 导出需要完整的文档快照"));
        };
        let (before, after) = html.split_at(head + "<head>".len());
        Ok([before, PDF_POLICY, after].concat())
    }

    fn printable_html(html: &str, options: PdfExportOptions) -> Result<String, AppError> {
        let secured = secured_html(html)?;
        let Some(end) = secured
            .as_bytes()
            .windows(b"</head>".len())
            .position(|tag| tag.eq_ignore_ascii_case(b"</head>"))
        else {
            return Err(AppError::invalid_argument("打印需要完整的文档快照"));
        };
        let (head, rest) = secured.split_at(end);
        Ok([head, &options.print_page_css(), rest].concat())
    }

    fn release_print_resources(resources: &Mutex<Option<(tempfile::TempDir, PrintReservation)>>) {
        let resources = resources
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if let Some((preview, _reservation)) = resources {
            if let Err(error) = preview.close() {
                log::warn!("清理打印预览临时目录失败：{error}");
            }
        }
    }

    pub(super) fn open_document_print(
        app: AppHandle,
        owner: WebviewWindow,
        title: String,
        html: String,
        options: PdfExportOptions,
    ) -> Result<(), AppError> {
        let reservation = PrintReservation::acquire(owner.label())?;
        let html = printable_html(&html, options)?;
        let preview = tempfile::Builder::new()
            .prefix("quicknote-document-print-")
            .tempdir()?;
        let preview_file = preview.path().join("preview.html");
        fs::write(&preview_file, html)?;
        let url = Url::from_file_path(&preview_file)
            .map_err(|_| AppError::internal("无法建立打印预览"))?;
        let accepted_url = url.clone();
        let label = format!("quicknote-document-print-{}", uuid::Uuid::new_v4().simple());
        let title: String = title
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(96)
            .collect();
        let caption = if title.is_empty() {
            "QuickNote 打印预览".to_owned()
        } else {
            format!("QuickNote 打印预览 - {title}")
        };
        let window = WebviewWindowBuilder::new(
            &app,
            label,
            WebviewUrl::External(Url::parse("about:blank").expect("static blank URL")),
        )
        .owner(&owner)
        .map_err(|error| AppError::internal("无法关联打印窗口").with_details(error.to_string()))?
        .title(caption)
        .inner_size(960.0, 760.0)
        .center()
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .incognito(true)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(move |target| target.as_str() == "about:blank" || target == &accepted_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|error| AppError::internal("无法建立打印预览").with_details(error.to_string()))?;
        let resources = Arc::new(Mutex::new(Some((preview, reservation))));
        let on_close = resources.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                release_print_resources(&on_close);
            }
        });

        let result = present_document_print(&window, url);
        if result.is_err() && window.destroy().is_err() {
            release_print_resources(&resources);
        }
        result
    }

    fn present_document_print(window: &WebviewWindow, preview: Url) -> Result<(), AppError> {
        let (finish, result) = mpsc::channel();
        let deadline = Instant::now() + PRINT_TIMEOUT;
        let visible = window.clone();
        window
            .with_webview(move |platform| {
                let opened = finish.clone();
                let setup = lock_preview(&platform, &preview).and_then(|webview| {
                    unsafe {
                        webview
                            .Settings()?
                            .SetAreDefaultContextMenusEnabled(false)?
                    };
                    load_preview(&webview, preview, move |source, succeeded| {
                        let result = if succeeded {
                            show_browser_print(&visible, &source)
                        } else {
                            Err(AppError::internal("无法载入打印预览"))
                        };
                        let _ = opened.send(result);
                    })
                });
                if let Err(error) = setup {
                    let _ = finish.send(Err(document_print_error(error)));
                }
            })
            .map_err(|error| AppError::internal("无法启动打印").with_details(error.to_string()))?;
        result
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| AppError::internal("打印预览启动超时，请重试"))?
    }

    fn document_print_error(error: windows_core::Error) -> AppError {
        AppError::internal("WebView2 无法打开打印对话框，请更新 WebView2 后重试")
            .with_details(error.to_string())
    }

    fn show_browser_print(window: &WebviewWindow, webview: &ICoreWebView2) -> Result<(), AppError> {
        ensure_print_not_quitting(window.app_handle())?;
        let printer: ICoreWebView2_16 = webview.cast().map_err(document_print_error)?;
        window
            .show()
            .and_then(|_| window.set_focus())
            .map_err(|error| {
                AppError::internal("无法显示打印预览").with_details(error.to_string())
            })?;
        // This opens a user-controlled dialog; no printer job is sent here.
        unsafe { printer.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER) }
            .map_err(document_print_error)
    }

    fn commit_pdf(
        staged: &Path,
        destination: &Path,
        confirmed: Option<OutputStamp>,
    ) -> Result<(), AppError> {
        validate_export_destination(destination, "pdf")?;
        let mut file = OpenOptions::new().read(true).write(true).open(staged)?;
        let mut header = [0u8; 5];
        file.read_exact(&mut header)?;
        if &header != b"%PDF-" || file.metadata()?.len() < 256 {
            return Err(AppError::internal("WebView2 未生成有效的 PDF 文件"));
        }
        file.sync_all()?;
        drop(file);
        if destination_stamp(destination)? != confirmed {
            return Err(AppError::invalid_argument(
                "保存位置在导出时发生变化，请重新选择",
            ));
        }
        if confirmed.is_none() {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
            let source: Vec<_> = staged.as_os_str().encode_wide().chain([0]).collect();
            let target: Vec<_> = destination.as_os_str().encode_wide().chain([0]).collect();
            // No replace flag: an unexpected file created after the check is never overwritten.
            if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), 0) } == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        } else {
            // The native dialog confirmed a replacement. Both paths are on the same volume.
            fs::rename(staged, destination)?;
        }
        Ok(())
    }

    pub(super) fn export(
        app: AppHandle,
        window: WebviewWindow,
        title: String,
        html: String,
        options: PdfExportOptions,
    ) -> Result<Option<String>, AppError> {
        let _job = EXPORTING
            .try_lock()
            .map_err(|_| AppError::invalid_argument("正在导出 PDF，请等待当前任务完成"))?;
        let html = secured_html(&html)?;
        let Some(destination) = selected_path(&app, &window, &title)? else {
            return Ok(None);
        };
        let destination = validate_export_destination(&destination, "pdf")?;
        let confirmed = destination_stamp(&destination)?;
        let parent = destination.parent().expect("validated PDF destination");
        let staged = tempfile::Builder::new()
            .prefix(".quicknote-pdf-")
            .tempdir_in(parent)?;
        let preview = tempfile::Builder::new()
            .prefix("quicknote-print-")
            .tempdir()?;
        let preview_file = preview.path().join("preview.html");
        fs::write(&preview_file, html)?;
        let preview_url = Url::from_file_path(&preview_file)
            .map_err(|_| AppError::internal("无法建立 PDF 预览"))?;
        let pdf = staged.path().join("export.pdf");
        render_pdf(&app, preview_url, &pdf, options)?;
        commit_pdf(&pdf, &destination, confirmed)?;
        Ok(Some(display_path(&destination)))
    }

    fn render_pdf(
        app: &AppHandle,
        preview: Url,
        pdf: &Path,
        options: PdfExportOptions,
    ) -> Result<(), AppError> {
        let accepted_url = preview.clone();
        let label = format!("quicknote-print-{}", uuid::Uuid::new_v4().simple());
        let window = WebviewWindowBuilder::new(
            app,
            label,
            WebviewUrl::External(Url::parse("about:blank").expect("static blank URL")),
        )
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .incognito(true)
        .on_navigation(move |url| url.as_str() == "about:blank" || url == &accepted_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|error| AppError::internal("无法建立 PDF 预览").with_details(error.to_string()))?;
        let window = PreviewWindow(window);
        let (finish, result) = mpsc::channel();
        let output = pdf.to_owned();
        let deadline = Instant::now() + PRINT_TIMEOUT;
        window
            .0
            .with_webview(move |platform| {
                if let Err(error) = start_print(platform, preview, output, options, finish.clone())
                {
                    let _ = finish.send(Err(webview_error(error)));
                }
            })
            .map_err(|error| {
                AppError::internal("无法启动 PDF 导出").with_details(error.to_string())
            })?;
        result
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| AppError::internal("PDF 生成超时，请重试"))??;
        if options.include_bookmarks {
            bookmarks::print(&window.0, pdf, options, deadline)?;
        }
        Ok(())
    }

    fn webview_error(error: windows_core::Error) -> AppError {
        AppError::internal("WebView2 PDF 导出失败").with_details(error.to_string())
    }

    fn start_print(
        platform: PlatformWebview,
        preview: Url,
        output: PathBuf,
        print_options: PdfExportOptions,
        finish: mpsc::Sender<Result<(), AppError>>,
    ) -> windows_core::Result<()> {
        let environment = platform.environment();
        let webview = lock_preview(&platform, &preview)?;
        load_preview(&webview, preview, move |source, succeeded| {
            if !succeeded {
                let _ = finish.send(Err(AppError::internal("无法载入 PDF 预览")));
            } else if print_options.include_bookmarks {
                // The background worker transfers the outline PDF in bounded chunks.
                let _ = finish.send(Ok(()));
            } else {
                let started = source.cast().and_then(|source| {
                    print_document(
                        source,
                        &environment.cast()?,
                        &output,
                        print_options,
                        finish.clone(),
                    )
                });
                if let Err(error) = started {
                    let _ = finish.send(Err(webview_error(error)));
                }
            }
        })
    }

    fn lock_preview(
        platform: &PlatformWebview,
        preview: &Url,
    ) -> windows_core::Result<ICoreWebView2> {
        // The controller, event handlers, and print request all remain on WebView2's UI thread.
        unsafe {
            let webview = platform.controller().CoreWebView2()?;
            let environment = platform.environment();
            let options = webview.Settings()?;
            options.SetAreDevToolsEnabled(false)?;
            options.SetIsScriptEnabled(false)?;
            options.SetIsWebMessageEnabled(false)?;
            options.SetAreHostObjectsAllowed(false)?;
            webview
                .AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
            let response =
                environment.CreateWebResourceResponse(None, 403, w!("Forbidden"), w!(""))?;
            let allowed = preview.clone();
            let resource = WebResourceRequestedEventHandler::create(Box::new(move |_, event| {
                if let Some(event) = event {
                    let mut raw = PWSTR::null();
                    event.Request()?.Uri(&mut raw)?;
                    let address = CoTaskMemPWSTR::from(raw).to_string();
                    if !address.starts_with("data:")
                        && Url::parse(&address).ok().as_ref() != Some(&allowed)
                    {
                        event.SetResponse(&response)?;
                    }
                }
                Ok(())
            }));
            webview.add_WebResourceRequested(&resource, &mut 0)?;
            Ok(webview)
        }
    }

    fn load_preview(
        webview: &ICoreWebView2,
        preview: Url,
        loaded: impl FnOnce(ICoreWebView2, bool) + 'static,
    ) -> windows_core::Result<()> {
        unsafe {
            // Identify this file's navigation. The initial blank navigation may also complete.
            let requested_id = Rc::new(Cell::new(None));
            let load_id = requested_id.clone();
            let allowed = preview.clone();
            let starting = NavigationStartingEventHandler::create(Box::new(move |_, event| {
                if let Some(event) = event {
                    let mut raw = PWSTR::null();
                    event.Uri(&mut raw)?;
                    let address = CoTaskMemPWSTR::from(raw).to_string();
                    if Url::parse(&address).ok().as_ref() == Some(&allowed) {
                        let mut id = 0;
                        event.NavigationId(&mut id)?;
                        load_id.set(Some(id));
                    }
                }
                Ok(())
            }));
            webview.add_NavigationStarting(&starting, &mut 0)?;
            // Refreshing a visible preview must not reopen the native print dialog.
            let loaded = RefCell::new(Some(loaded));
            let complete =
                NavigationCompletedEventHandler::create(Box::new(move |source, event| {
                    let (Some(source), Some(event)) = (source, event) else {
                        return Ok(());
                    };
                    let mut id = 0;
                    event.NavigationId(&mut id)?;
                    if requested_id.get() != Some(id) {
                        return Ok(());
                    }
                    requested_id.set(None);
                    let mut succeeded = windows_core::BOOL(0);
                    event.IsSuccess(&mut succeeded)?;
                    let handler = loaded.borrow_mut().take();
                    if let Some(handler) = handler {
                        handler(source, succeeded.as_bool());
                    }
                    Ok(())
                }));
            webview.add_NavigationCompleted(&complete, &mut 0)?;
            webview.Navigate(&HSTRING::from(preview.as_str()))
        }
    }

    fn print_document(
        webview: ICoreWebView2_7,
        environment: &ICoreWebView2Environment6,
        output: &Path,
        options: PdfExportOptions,
        finish: mpsc::Sender<Result<(), AppError>>,
    ) -> windows_core::Result<()> {
        let complete = PrintToPdfCompletedHandler::create(Box::new(move |result, succeeded| {
            let verified = result.map_err(webview_error).and_then(|_| {
                succeeded
                    .then_some(())
                    .ok_or_else(|| AppError::internal("WebView2 未能保存 PDF"))
            });
            let _ = finish.send(verified);
            Ok(())
        }));
        unsafe {
            let settings = environment.CreatePrintSettings()?;
            settings.SetShouldPrintBackgrounds(true)?;
            settings.SetShouldPrintHeaderAndFooter(false)?;
            // The paper dimensions describe the portrait sheet. WebView2 rotates it once.
            let (width, height) = options.paper.dimensions_inches();
            settings.SetPageWidth(width)?;
            settings.SetPageHeight(height)?;
            settings.SetOrientation(match options.orientation {
                PdfOrientation::Portrait => COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
                PdfOrientation::Landscape => COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
            })?;
            let (vertical, horizontal) = options.margins_inches();
            settings.SetMarginTop(vertical)?;
            settings.SetMarginBottom(vertical)?;
            settings.SetMarginLeft(horizontal)?;
            settings.SetMarginRight(horizontal)?;
            webview.PrintToPdf(&HSTRING::from(output.as_os_str()), &settings, &complete)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn print_snapshot_prepends_policy_and_applies_page_styles_after_existing_css() {
            let options: PdfExportOptions = serde_json::from_value(serde_json::json!({
                "paper": "a5",
                "orientation": "landscape",
                "marginVerticalMm": 12.5,
                "marginHorizontalMm": 0,
            }))
            .unwrap();
            let page = "<!doctype html><html><head><style>@page { margin: 5mm; }</style></head><body>笔记</body></html>";
            assert_eq!(
                printable_html(page, options.validate().unwrap()).unwrap(),
                format!(
                    "<!doctype html><html><head>{PDF_POLICY}<style>@page {{ margin: 5mm; }}</style>\
                    <style>@media print {{ @page {{ size: A5 landscape; margin: 12.5mm 0mm; }} }}</style>\
                    </head><body>笔记</body></html>"
                )
            );
            assert!(printable_html("<html><head>", options).is_err());
            assert!(printable_html("<html><body>没有完整文档头</body></html>", options).is_err());
            assert!(printable_html("<head></head>\0", options).is_err());
        }

        #[test]
        fn print_resources_reserve_only_one_preview_per_owner_and_cleanup_once() {
            let label = uuid::Uuid::new_v4().to_string();
            let reservation = PrintReservation::acquire(&label).unwrap();
            assert!(PrintReservation::acquire(&label).is_err());
            assert!(PrintReservation::acquire(&format!("{label}-other")).is_ok());
            let dir = tempfile::tempdir().unwrap();
            let saved = dir.path().join("preview.html");
            fs::write(&saved, "合成内容").unwrap();
            let resources = Mutex::new(Some((dir, reservation)));
            release_print_resources(&resources);
            release_print_resources(&resources);
            assert!(!saved.exists());
            assert!(PrintReservation::acquire(&label).is_ok());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn omitted_pdf_options_keep_a4_portrait_and_default_margins() {
        let options = PdfExportOptions::default()
            .validate()
            .expect("valid default");
        assert!(matches!(options.paper, PdfPaper::A4));
        assert!(matches!(options.orientation, PdfOrientation::Portrait));
        assert!(!options.include_bookmarks);
        let (vertical, horizontal) = options.margins_inches();
        assert_eq!((vertical, horizontal), (16.0 / 25.4, 18.0 / 25.4));
    }

    #[test]
    fn pdf_options_accept_camel_case_and_keep_paper_dimensions_unrotated() {
        let options: PdfExportOptions = serde_json::from_value(serde_json::json!({
            "paper": "a5",
            "orientation": "landscape",
            "marginVerticalMm": 0,
            "marginHorizontalMm": 40,
        }))
        .expect("valid option names");
        let options = options.validate().expect("valid margin endpoints");
        assert!(matches!(options.orientation, PdfOrientation::Landscape));
        assert!(!options.include_bookmarks);
        assert_eq!(
            options.paper.dimensions_inches(),
            (148.0 / 25.4, 210.0 / 25.4)
        );
        assert_eq!(
            PdfPaper::A4.dimensions_inches(),
            (210.0 / 25.4, 297.0 / 25.4)
        );
        assert_eq!(PdfPaper::Letter.dimensions_inches(), (8.5, 11.0));
        assert_eq!(options.margins_inches(), (0.0, 40.0 / 25.4));
    }

    #[test]
    fn pdf_options_reject_nonfinite_out_of_range_and_unknown_values() {
        for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.01, 40.01] {
            assert!(PdfExportOptions {
                margin_vertical_mm: invalid,
                ..Default::default()
            }
            .validate()
            .is_err());
            assert!(PdfExportOptions {
                margin_horizontal_mm: invalid,
                ..Default::default()
            }
            .validate()
            .is_err());
        }
        assert!(
            serde_json::from_value::<PdfExportOptions>(serde_json::json!({
                "paper": "legal",
                "orientation": "portrait",
                "marginVerticalMm": 16,
                "marginHorizontalMm": 18,
            }))
            .is_err()
        );
    }
}
