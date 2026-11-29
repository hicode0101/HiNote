//! 打印命令（与 HiEditor 同思路）：
//! Windows 调系统 Win32 打印公共对话框 + GDI 直印；其他平台/调用失败
//! 时由前端回退 WebView iframe 打印。渲染内容（Markdown 预览）始终走前端
//! iframe，保证排版样式完整。
//! PDF 打印：前端把各页渲染成位图传过来，弹同一系统打印对话框后 GDI 直印
//!（无打印预览），不依赖系统 PDF 关联程序。

use tauri::Manager;

/// 调起系统打印对话框直印纯文本。返回结果文案（"cancelled" 表示用户取消）。
#[tauri::command]
pub fn print_text(app: tauri::AppHandle, title: String, text: String) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = app
            .get_webview_window("main")
            .ok_or("主窗口不存在")?
            .hwnd()
            .map_err(|e| format!("获取窗口句柄失败：{e}"))?
            .0 as *mut core::ffi::c_void;
        return crate::winprint::show_print_dialog(
            windows::Win32::Foundation::HWND(hwnd),
            &title,
            text,
        );
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&app, &title, &text);
        Err("此平台暂不支持系统打印对话框".into())
    }
}

/// PDF 打印：前端渲染好的页位图（JPEG base64）→ 弹系统打印对话框 → GDI 直印。
#[tauri::command]
pub fn print_pdf_pages(
    app: tauri::AppHandle,
    title: String,
    pages: Vec<String>,
) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = app
            .get_webview_window("main")
            .ok_or("主窗口不存在")?
            .hwnd()
            .map_err(|e| format!("获取窗口句柄失败：{e}"))?
            .0 as *mut core::ffi::c_void;
        return crate::winprint::show_print_dialog_images(
            windows::Win32::Foundation::HWND(hwnd),
            &title,
            &pages,
        );
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&app, &title, &pages);
        Err("此平台暂不支持系统打印对话框".into())
    }
}
