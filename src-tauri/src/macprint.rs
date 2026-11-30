//! macOS 系统打印：NSPrintOperation 弹原生打印面板（文本 / 渲染 HTML / PDF）。
//!
//! WKWebView 不实现 `window.print()`，前端的隐藏 iframe 回退在 mac 上是
//! no-op，所以三类打印统一走原生侧：
//! - 文本：等宽 NSAttributedString → NSTextView，文本视图自带逐行分页；
//! - 渲染 HTML：NSAttributedString 的旧版 WebKit HTML 导入（同步、主线程）。
//!   预览 CSS 里的变量 / 现代布局会被忽略，本地图片不会嵌入——按"可打印的
//!   排版文稿"对待，Windows 的 iframe 打印不受影响；
//! - PDF：CGPDFDocument + 自定义分页 NSView，逐页矢量绘制，无损缩放。

use std::path::Path;
use std::sync::mpsc;

use objc2::define_class;
use objc2::rc::Retained;
use objc2::DeclaredClass;
use objc2::runtime::Bool;
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
  NSAttributedStringAppKitDocumentFormats, NSFont, NSGraphicsContext, NSPrintInfo,
  NSPrintOperation,
  NSTextView, NSView,
};
use objc2_core_graphics::{CGDataProvider, CGPDFBox, CGPDFDocument, CGPDFPage, CGContext};
use objc2_foundation::{
  NSAttributedString, NSObjectProtocol, NSData, NSPoint, NSRange, NSRect, NSSize, NSString,
};
use tauri::AppHandle;

type MainResult<T> = Result<T, String>;

/// AppKit UI 必须在主线程；命令线程阻塞等结果，主线程弹模态打印面板。
fn run_on_main<T, F>(app: &AppHandle, f: F) -> MainResult<T>
where
  T: Send + 'static,
  F: FnOnce(MainThreadMarker) -> MainResult<T> + Send + 'static,
{
  let (tx, rx) = mpsc::channel();
  app
    .run_on_main_thread(move || {
      let result = match MainThreadMarker::new() {
        Some(mtm) => f(mtm),
        None => Err("主线程标记不可用".into()),
      };
      let _ = tx.send(result);
    })
    .map_err(|e| format!("调度主线程失败：{e}"))?;
  match rx.recv() {
    Ok(res) => res,
    Err(_) => Err("打印流程意外退出".to_string()),
  }
}

/// 纸张减去边距的内容区；个别驱动边距异常时兜底。
fn printable_size(pi: &NSPrintInfo) -> (f64, f64) {
  let paper = pi.paperSize();
  let w = paper.width - pi.leftMargin() - pi.rightMargin();
  let h = paper.height - pi.topMargin() - pi.bottomMargin();
  let w = if w > 20.0 { w } else { paper.width * 0.9 };
  let h = if h > 20.0 { h } else { paper.height * 0.9 };
  (w, h)
}

/// NSTextView 打印管线：文本视图自带逐行分页，不会切断单行文字。
fn print_via_text_view(
  mtm: MainThreadMarker,
  attr: &NSAttributedString,
  font: Option<&NSFont>,
  title: &str,
) -> MainResult<String> {
  let pi = NSPrintInfo::sharedPrintInfo();
  let (cw, ch) = printable_size(&pi);

  let tv = NSTextView::initWithFrame(
    NSTextView::alloc(mtm),
    NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(cw, ch)),
  );
  tv.setEditable(false);

  let storage = unsafe { tv.textStorage() }.ok_or("文本视图初始化失败")?;
  storage.setAttributedString(attr);
  // 无属性文本需要显式指定字体（setFont_range 才作用于已有内容）
  if let Some(f) = font {
    tv.setFont(Some(f));
    let len = storage.length();
    if len > 0 {
      tv.setFont_range(f, NSRange::new(0, len));
    }
  }
  // 强制排版，量出全文总高后把视图拉到等高
  let container = unsafe { tv.textContainer() }.ok_or("文本视图初始化失败")?;
  container.setContainerSize(NSSize::new(cw, 1.0e9));
  let lm = unsafe { tv.layoutManager() }.ok_or("文本视图初始化失败")?;
  let len = storage.length();
  unsafe {
    lm.glyphRangeForCharacterRange_actualCharacterRange(NSRange::new(0, len), std::ptr::null_mut())
  };
  let used = lm.usedRectForTextContainer(&container);
  let total_h = (used.size.height + 12.0).max(ch);
  tv.setFrame(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(cw, total_h)));

  let op = NSPrintOperation::printOperationWithView_printInfo(&tv, &pi);
  op.setJobTitle(Some(&NSString::from_str(title)));
  op.setShowsProgressPanel(true);
  if op.runOperation() {
    Ok("已发送到打印机".into())
  } else {
    Ok("cancelled".into())
  }
}

/// 纯文本：等宽字体直印（与 Windows 的文本打印观感一致）。
pub fn print_text(app: &AppHandle, title: &str, text: &str) -> MainResult<String> {
  let (title, text) = (title.to_string(), text.to_string());
  run_on_main(app, move |mtm| {
    let attr = NSAttributedString::initWithString(
      NSAttributedString::alloc(),
      &NSString::from_str(&text),
    );
    let font = NSFont::fontWithName_size(&NSString::from_str("Menlo"), 10.0)
      .unwrap_or_else(|| NSFont::systemFontOfSize(10.0));
    print_via_text_view(mtm, &attr, Some(&font), &title)
  })
}

/// 渲染 HTML（Markdown 预览）：NSAttributedString 旧版 HTML 导入。
pub fn print_html(app: &AppHandle, title: &str, styles_html: &str, body_html: &str) -> MainResult<String> {
  let (title, html) = (
    title.to_string(),
    format!(
      "<html><head><meta charset=\"utf-8\"><style>body {{ margin: 0; }} {styles_html}</style></head><body class=\"md-preview\">{body_html}</body></html>"
    ),
  );
  run_on_main(app, move |mtm| {
    let data = NSData::with_bytes(html.as_bytes());
    let attr = {
      #[allow(deprecated)] // HTML 导入自 macOS 10.11 起标记废弃，但仍是现成的同步方案
      unsafe {
        <NSAttributedString as NSAttributedStringAppKitDocumentFormats>::initWithHTML_documentAttributes(
          NSAttributedString::alloc(),
          &data,
          None,
        )
      }
    }
    .ok_or("HTML 解析失败")?;
    print_via_text_view(mtm, &attr, None, &title)
  })
}

/// PDF 文件：CGPDFDocument 逐页矢量绘制进打印面板。
pub fn print_pdf(app: &AppHandle, title: &str, path: &str) -> MainResult<String> {
  let (title, path) = (title.to_string(), path.to_string());
  run_on_main(app, move |mtm| {
    let p = Path::new(&path);
    let bytes = std::fs::read(p).map_err(|e| format!("读取 PDF 失败：{e}"))?;
    let data = NSData::with_bytes(&bytes);
    let cfdata: &objc2_core_foundation::CFData = data.as_ref();
    let provider = CGDataProvider::with_cf_data(Some(cfdata)).ok_or("创建 PDF 数据源失败")?;
    let doc = CGPDFDocument::with_provider(Some(&provider)).ok_or("解析 PDF 失败")?;
    let page_count = CGPDFDocument::number_of_pages(Some(&doc));
    if page_count == 0 {
      return Err("PDF 没有页面".into());
    }

    let pi = NSPrintInfo::sharedPrintInfo();
    let (cw, ch) = printable_size(&pi);
    // doc 的引用计数由本闭包持有；drawRect 只在 runOperation 期间访问指针
    // alloc + set_ivars 返回 PartialInit；用 super 接收器走两段式 initWithFrame
    let view: Retained<PdfPrintView> = unsafe {
      objc2::msg_send![
        super(
          PdfPrintView::alloc(mtm).set_ivars(PdfPrintViewIvars {
            doc_ptr: &*doc as *const CGPDFDocument as usize,
            page_count,
            content_w: cw,
            content_h: ch,
          })
        ),
        initWithFrame: NSRect::new(
          NSPoint::new(0.0, 0.0),
          NSSize::new(cw, ch * page_count as f64),
        ),
      ]
    };

    let op = NSPrintOperation::printOperationWithView_printInfo(&view, &pi);
    op.setJobTitle(Some(&NSString::from_str(&title)));
    op.setShowsProgressPanel(true);
    if op.runOperation() {
      Ok(format!("已发送 {page_count} 页到打印机"))
    } else {
      Ok("cancelled".into())
    }
  })
}

struct PdfPrintViewIvars {
  doc_ptr: usize,
  page_count: usize,
  content_w: f64,
  content_h: f64,
}

define_class!(
  #[unsafe(super(NSView))]
  #[ivars = PdfPrintViewIvars]
  struct PdfPrintView;

  // 自定义分页：一张打印纸放一个 PDF 页，视图坐标系（原点左下）里逐行堆叠。
  impl PdfPrintView {
    #[unsafe(method(knowsPageRange:))]
    fn knows_page_range(&self, range: *mut NSRange) -> Bool {
      let n = self.ivars().page_count;
      unsafe { *range = NSRange::new(1, n) };
      Bool::YES
    }

    #[unsafe(method(rectForPage:))]
    fn rect_for_page(&self, page: isize) -> NSRect {
      let iv = self.ivars();
      // page 从 1 开始；第 1 页放在最顶行
      let row = (iv.page_count as isize - page).max(0) as f64;
      NSRect::new(
        NSPoint::new(0.0, row * iv.content_h),
        NSSize::new(iv.content_w, iv.content_h),
      )
    }

    #[unsafe(method(drawRect:))]
    fn draw_rect(&self, dirty: NSRect) {
      let iv = self.ivars();
      if iv.content_h <= 0.0 || iv.doc_ptr == 0 {
        return;
      }
      let Some(ctx_host) = NSGraphicsContext::currentContext() else {
        return;
      };
      let ctx = ctx_host.CGContext();
      // SAFETY: 指针仅在 runOperation（模态、主线程）期间被 drawRect 读取，
      // 且引用计数由 print_pdf 闭包全程持有。
      let doc = unsafe { &*(iv.doc_ptr as *const CGPDFDocument) };
      let row = (((dirty.origin.y / iv.content_h) + 0.5).floor().max(0.0)) as usize;
      let page_no = iv.page_count.saturating_sub(row);
      if page_no == 0 {
        return;
      }
      let Some(page) = CGPDFDocument::page(Some(doc), page_no) else {
        return;
      };
      let media = CGPDFPage::box_rect(Some(&page), CGPDFBox::MediaBox);
      if media.size.width <= 0.0 || media.size.height <= 0.0 {
        return;
      }
      let s = (dirty.size.width / media.size.width).min(dirty.size.height / media.size.height);
      let dx = dirty.origin.x + (dirty.size.width - media.size.width * s) / 2.0;
      let dy = dirty.origin.y + (dirty.size.height - media.size.height * s) / 2.0;
      CGContext::save_g_state(Some(&ctx));
      CGContext::translate_ctm(Some(&ctx), dx, dy);
      CGContext::scale_ctm(Some(&ctx), s, s);
      CGContext::draw_pdf_page(Some(&ctx), Some(&page));
      CGContext::restore_g_state(Some(&ctx));
    }
  }

  unsafe impl NSObjectProtocol for PdfPrintView {}
);
