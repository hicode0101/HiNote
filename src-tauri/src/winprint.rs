//! Windows 系统打印。
//!
//! 弹出 comdlg32 的 PrintDlgEx —— 与记事本相同的"从 Win32 应用程序打印"公共对话框，
//! 确认后直接 GDI 直印（无打印预览）。两种打印内容：
//! - 纯文本（编辑区源文本）：Consolas 10pt 等宽、按字符宽度贪心折行（CJK 友好）；
//! - 页位图（PDF 打印）：前端 pdf.js 渲染好的 JPEG 页图，逐页 StretchDIBits
//!   等比缩放居中绘制 —— 不依赖系统 PDF 关联程序。

use std::collections::HashMap;
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HWND, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateFontW, DeleteObject, GetDeviceCaps, GetTextExtentPoint32W, GetTextMetricsW,
    SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchDIBits, TextOutW, BI_RGB,
    BITMAPINFO, BITMAPINFOHEADER, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET,
    DEFAULT_PITCH, DIB_RGB_COLORS, FF_DONTCARE, FW_NORMAL, HALFTONE, HDC, HGDIOBJ, HORZRES,
    LOGPIXELSY, OUT_DEFAULT_PRECIS, RGBQUAD, SRCCOPY, TEXTMETRICW, VERTRES,
};
use windows::Win32::Storage::Xps::{EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Controls::Dialogs::{
    PrintDlgExW, PD_PAGENUMS, PD_RETURNDC, PD_RESULT_PRINT, PRINTDLGEXW, PRINTPAGERANGE,
};

/// 对话框确认后的打印任务：打印机 DC + 用户选择的页码范围。
struct PrintJob {
    hdc: HDC,
    range: Option<(u32, u32)>,
}

/// 弹出系统打印对话框；用户取消返回 Ok(None)，确认返回 DC 与页码范围。
unsafe fn show_print_dialog_dc(owner: HWND) -> Result<Option<PrintJob>, String> {
    // PrintDlgEx 需要 COM；已在 STA 时忽略返回值。
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);

    let mut pd: PRINTDLGEXW = std::mem::zeroed();
    pd.lStructSize = std::mem::size_of::<PRINTDLGEXW>() as u32;
    pd.hwndOwner = owner;
    pd.Flags = PD_RETURNDC;
    let mut page_range = PRINTPAGERANGE {
        nFromPage: 1,
        nToPage: 9999,
    };
    pd.lpPageRanges = &mut page_range;
    pd.nMaxPageRanges = 1;
    pd.nMinPage = 1;
    pd.nMaxPage = 9999;
    pd.nStartPage = 0xFFFF_FFFF; // START_PAGE_GENERAL

    let hr = PrintDlgExW(&mut pd);
    if let Err(e) = hr {
        return Err(format!("无法打开打印对话框（{e}）"));
    }
    if pd.hDevMode.0.is_null() {
        let _ = GlobalFree(Some(pd.hDevMode));
    }
    if pd.hDevNames.0.is_null() {
        let _ = GlobalFree(Some(pd.hDevNames));
    }

    if pd.dwResultAction != PD_RESULT_PRINT {
        return Ok(None);
    }
    if pd.hDC.is_invalid() {
        return Err("未能获取打印机设备上下文".into());
    }

    let range = if pd.Flags.0 & PD_PAGENUMS.0 != 0 && pd.nPageRanges >= 1 {
        Some((page_range.nFromPage, page_range.nToPage))
    } else {
        None
    };
    Ok(Some(PrintJob { hdc: pd.hDC, range }))
}

/// 纯文本：系统打印对话框 + GDI 直印。返回结果文案（"cancelled" 表示用户取消）。
pub fn show_print_dialog(owner: HWND, doc_name: &str, text: String) -> Result<String, String> {
    unsafe {
        let Some(job) = show_print_dialog_dc(owner)? else {
            return Ok("cancelled".into());
        };
        draw_and_print(job.hdc, doc_name, &text, job.range)
            .map(|pages| format!("已发送 {pages} 页到打印机"))
    }
}

/// 页位图（JPEG base64）：系统打印对话框 + 逐页 GDI 直印。
pub fn show_print_dialog_images(
    owner: HWND,
    doc_name: &str,
    pages_b64: &[String],
) -> Result<String, String> {
    unsafe {
        let Some(job) = show_print_dialog_dc(owner)? else {
            return Ok("cancelled".into());
        };
        let pages = decode_pages(pages_b64)?;
        draw_images(job.hdc, doc_name, &pages, job.range)
            .map(|sent| format!("已发送 {sent} 页到打印机"))
    }
}

struct PageBmp {
    w: u32,
    h: u32,
    /// 32bpp BGRA（自上而下），供 StretchDIBits 直接使用。
    bgra: Vec<u8>,
}

/// 解码前端传来的 JPEG base64 页图，并转成 GDI 需要的 BGRA 位图。
fn decode_pages(pages_b64: &[String]) -> Result<Vec<PageBmp>, String> {
    use base64::Engine as _;
    let mut pages = Vec::new();
    for (i, b64) in pages_b64.iter().enumerate() {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("第 {} 页打印数据解码失败：{e}", i + 1))?;
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("第 {} 页打印图像解码失败：{e}", i + 1))?
            .to_rgba8();
        let (w, h) = (img.width(), img.height());
        let mut raw = img.into_raw();
        for px in raw.chunks_exact_mut(4) {
            px.swap(0, 2); // RGBA → BGRA
        }
        pages.push(PageBmp { w, h, bgra: raw });
    }
    if pages.is_empty() {
        return Err("没有可打印的页面".into());
    }
    Ok(pages)
}

/// 逐页把位图等比缩放居中绘制到打印机 DC。
unsafe fn draw_images(
    hdc: HDC,
    doc_name: &str,
    pages: &[PageBmp],
    range: Option<(u32, u32)>,
) -> Result<usize, String> {
    let page_w = GetDeviceCaps(Some(hdc), HORZRES).max(1);
    let page_h = GetDeviceCaps(Some(hdc), VERTRES).max(1);
    let total = pages.len();
    let (first, last) = match range {
        Some((f, t)) => {
            let f = (f as usize).max(1).min(total);
            let t = (t as usize).max(f).min(total);
            (f - 1, t - 1)
        }
        None => (0, total - 1),
    };

    let name_h: HSTRING = doc_name.into();
    let di = DOCINFOW {
        cbSize: std::mem::size_of::<DOCINFOW>() as i32,
        lpszDocName: PCWSTR(name_h.as_ptr()),
        lpszOutput: PCWSTR::null(),
        lpszDatatype: PCWSTR::null(),
        fwType: 0,
    };
    if StartDocW(hdc, &di) <= 0 {
        return Err("StartDoc 失败".into());
    }

    let mut sent = 0usize;
    for page in first..=last {
        if StartPage(hdc) <= 0 {
            EndDoc(hdc);
            return Err("StartPage 失败".into());
        }
        let p = &pages[page];
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: p.w as i32,
                biHeight: -(p.h as i32), // 负高：自上而下的行序
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            bmiColors: [RGBQUAD::default(); 1],
        };
        // 等比缩放到可打印区，居中
        let scale = (page_w as f64 / p.w as f64).min(page_h as f64 / p.h as f64);
        let dw = ((p.w as f64 * scale).floor() as i32).max(1);
        let dh = ((p.h as f64 * scale).floor() as i32).max(1);
        let dx = (page_w - dw) / 2;
        let dy = (page_h - dh) / 2;
        SetStretchBltMode(hdc, HALFTONE);
        let _ = SetBrushOrgEx(hdc, 0, 0, None);
        let drawn = StretchDIBits(
            hdc,
            dx,
            dy,
            dw,
            dh,
            0,
            0,
            p.w as i32,
            p.h as i32,
            Some(p.bgra.as_ptr() as *const core::ffi::c_void),
            &bmi,
            DIB_RGB_COLORS,
            SRCCOPY,
        );
        if drawn <= 0 {
            EndDoc(hdc);
            return Err("页面绘制失败".into());
        }
        if EndPage(hdc) <= 0 {
            EndDoc(hdc);
            return Err("EndPage 失败".into());
        }
        sent += 1;
    }
    EndDoc(hdc);
    Ok(sent)
}

unsafe fn draw_and_print(
    hdc: HDC,
    doc_name: &str,
    text: &str,
    range: Option<(u32, u32)>,
) -> Result<usize, String> {
    let dpi = GetDeviceCaps(Some(hdc), LOGPIXELSY).max(1);
    let font_h = -(10 * dpi + 36) / 72; // 10pt
    let hfont = CreateFontW(
        font_h,
        0,
        0,
        0,
        FW_NORMAL.0 as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
        w!("Consolas"),
    );
    if hfont.is_invalid() {
        return Err("创建打印字体失败".into());
    }
    let old_font = SelectObject(hdc, HGDIOBJ(hfont.0));

    let mut tm = TEXTMETRICW::default();
    if !GetTextMetricsW(hdc, &mut tm).as_bool() {
        SelectObject(hdc, old_font);
        let _ = DeleteObject(HGDIOBJ(hfont.0));
        return Err("获取字体度量失败".into());
    }
    let line_h = (tm.tmHeight + tm.tmExternalLeading).max(1) as i32;
    let page_w = GetDeviceCaps(Some(hdc), HORZRES).max(1);
    let page_h = GetDeviceCaps(Some(hdc), VERTRES).max(1);
    let lines_per_page = (page_h / line_h).max(1) as usize;

    // 折行：Tab 展开为 4 空格，按字符宽度贪心换行
    let expanded = text.replace('\t', "    ");
    let mut cache: HashMap<char, i32> = HashMap::new();
    let mut segments: Vec<Vec<u16>> = Vec::new();
    for line in expanded.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        segments.extend(wrap_line(hdc, line, page_w, &mut cache));
    }
    if segments.is_empty() {
        segments.push(Vec::new());
    }
    let total_pages = segments.len().div_ceil(lines_per_page);

    let (first, last) = match range {
        Some((f, t)) => {
            let f = (f as usize).max(1).min(total_pages);
            let t = (t as usize).max(f).min(total_pages);
            (f - 1, t - 1)
        }
        None => (0, total_pages - 1),
    };

    let name_h: HSTRING = doc_name.into();
    let di = DOCINFOW {
        cbSize: std::mem::size_of::<DOCINFOW>() as i32,
        lpszDocName: PCWSTR(name_h.as_ptr()),
        lpszOutput: PCWSTR::null(),
        lpszDatatype: PCWSTR::null(),
        fwType: 0,
    };
    if StartDocW(hdc, &di) <= 0 {
        SelectObject(hdc, old_font);
        let _ = DeleteObject(HGDIOBJ(hfont.0));
        return Err("StartDoc 失败".into());
    }

    let mut sent = 0usize;
    for page in first..=last {
        if StartPage(hdc) <= 0 {
            EndDoc(hdc);
            SelectObject(hdc, old_font);
            let _ = DeleteObject(HGDIOBJ(hfont.0));
            return Err("StartPage 失败".into());
        }
        SelectObject(hdc, HGDIOBJ(hfont.0)); // 每页 DC 状态会重置
        let segs = &segments[page * lines_per_page..((page + 1) * lines_per_page).min(segments.len())];
        for (i, seg) in segs.iter().enumerate() {
            if seg.len() > 1 {
                let _ = TextOutW(hdc, 0, i as i32 * line_h, &seg[..seg.len() - 1]);
            }
        }
        if EndPage(hdc) <= 0 {
            EndDoc(hdc);
            SelectObject(hdc, old_font);
            let _ = DeleteObject(HGDIOBJ(hfont.0));
            return Err("EndPage 失败".into());
        }
        sent += 1;
    }
    EndDoc(hdc);

    SelectObject(hdc, old_font);
    let _ = DeleteObject(HGDIOBJ(hfont.0));
    Ok(sent)
}

unsafe fn wrap_line(
    hdc: HDC,
    line: &str,
    max_w: i32,
    cache: &mut HashMap<char, i32>,
) -> Vec<Vec<u16>> {
    if line.is_empty() {
        return vec![vec![0]]; // 仅含零终止符的空行
    }
    let mut segs: Vec<Vec<u16>> = Vec::new();
    let mut cur: Vec<u16> = Vec::new();
    let mut width = 0i32;
    for ch in line.chars() {
        let cw = *cache.entry(ch).or_insert_with(|| measure_char(hdc, ch));
        if width + cw > max_w && !cur.is_empty() {
            cur.push(0); // 零终止符，供 TextOutW 使用
            segs.push(std::mem::take(&mut cur));
            width = 0;
        }
        let mut enc = [0u16; 2];
        let encoded = ch.encode_utf16(&mut enc);
        cur.extend_from_slice(encoded);
        width += cw;
    }
    cur.push(0);
    segs.push(cur);
    segs
}

unsafe fn measure_char(hdc: HDC, ch: char) -> i32 {
    let mut enc = [0u16; 2];
    let encoded = ch.encode_utf16(&mut enc);
    let mut sz = SIZE { cx: 0, cy: 0 };
    let _ = GetTextExtentPoint32W(hdc, encoded, &mut sz);
    if sz.cx <= 0 { 1 } else { sz.cx }
}
