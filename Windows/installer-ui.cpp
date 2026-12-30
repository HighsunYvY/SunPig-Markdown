// Native styling for NSIS. The installer owns page navigation, progress,
// keyboard input and all file operations. This plug-in only lays out controls.
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <nsis/pluginapi.h>
#include <string>
#include <cstdlib>

#pragma comment(lib, "user32")
#pragma comment(lib, "gdi32")
#pragma comment(lib, "comctl32")
#pragma comment(lib, "dwmapi")
#pragma comment(lib, "gdiplus")
#pragma comment(lib, "advapi32")
#pragma comment(linker, "/EXPORT:Render=_Render")

namespace {
using std::wstring;
struct Palette {
    COLORREF surface, text, muted, button, hover, primary, danger, field, border;
};
constexpr Palette light = {
    RGB(248,249,251), RGB(25,28,33), RGB(94,99,109), RGB(233,235,239),
    RGB(222,226,232), RGB(42,102,207), RGB(183,53,47), RGB(255,255,255), RGB(217,221,228)
};
constexpr Palette dark = {
    RGB(32,35,41), RGB(245,246,249), RGB(182,187,198), RGB(54,58,67),
    RGB(68,74,86), RGB(43,106,222), RGB(193,63,55), RGB(41,45,53), RGB(70,75,85)
};
Palette colors;
ULONG_PTR graphicsToken;
int dpi;
HFONT body, titleFont, codeFont, captionFont;
HBRUSH background, field;
HICON icon;
HWND page, pathEdit;
enum Part : UINT_PTR { Neutral = 1, Primary, Danger, Check, Progress };
int px(int n) { return MulDiv(n,dpi,96); }

struct Args {
    stack_t **top;
    wstring text() {
        stack_t *arg = *top;
        if (!arg) return {};
        *top = arg->next;
        wstring value(arg->text);
        GlobalFree(arg);
        return value;
    }
    HWND handle() { return reinterpret_cast<HWND>(wcstoul(text().c_str(), nullptr, 10)); }
};

void move(HWND item, int x, int y, int w, int h) {
    SetWindowPos(item, HWND_TOP, px(x), px(y), px(w), px(h), SWP_NOACTIVATE | SWP_NOZORDER);
}

void rounded(HDC dc, RECT rect, int radius, COLORREF color) {
    using namespace Gdiplus;
    const int d = min(2 * px(radius), min(rect.right - rect.left, rect.bottom - rect.top));
    if (d <= 0) return;
    Graphics graphics(dc);
    graphics.SetSmoothingMode(SmoothingModeAntiAlias);
    GraphicsPath shape;
    shape.AddArc(rect.left, rect.top, d,d, 180,90);
    shape.AddArc(rect.right-d, rect.top, d,d, 270,90);
    shape.AddArc(rect.right-d, rect.bottom-d, d,d, 0,90);
    shape.AddArc(rect.left, rect.bottom-d, d,d, 90,90);
    shape.CloseFigure();
    SolidBrush brush(Color(GetRValue(color),GetGValue(color),GetBValue(color)));
    graphics.FillPath(&brush, &shape);
}

void drawControl(HWND window, HDC dc, Part part, bool hover) {
    RECT r;
    GetClientRect(window, &r);
    FillRect(dc,&r,background);
    if (part == Progress) {
        const int lo = int(SendMessageW(window,PBM_GETRANGE,TRUE,0));
        const int hi = int(SendMessageW(window,PBM_GETRANGE,FALSE,0));
        const int pos = int(SendMessageW(window,PBM_GETPOS,0,0));
        rounded(dc,r,4,colors.border);
        if (hi > lo && pos > lo) {
            r.right = MulDiv(pos-lo, r.right, hi-lo);
            rounded(dc,r,4,colors.primary);
        }
        return;
    }
    const bool down = (SendMessageW(window,BM_GETSTATE,0,0) & BST_PUSHED) != 0;
    const bool enabled = IsWindowEnabled(window);
    const bool focus = GetFocus() == window;
    COLORREF text = enabled ? colors.text : colors.muted;
    UINT format = DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX;
    if (part == Check) {
        int top = (r.bottom - px(16))/2;
        RECT box{0,top,px(16),top+px(16)};
        bool checked = SendMessageW(window,BM_GETCHECK,0,0) == BST_CHECKED;
        rounded(dc,box,4,focus || hover || checked ? colors.primary : colors.muted);
        if (checked) {
            Gdiplus::Graphics g(dc);
            g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
            Gdiplus::Pen pen(Gdiplus::Color::White, float(px(2)));
            Gdiplus::Point pts[]={{px(4),top+px(8)},{px(7),top+px(11)},{px(12),top+px(5)}};
            g.DrawLines(&pen,pts,3);
        } else {
            InflateRect(&box,-px(1),-px(1));
            rounded(dc,box,3,colors.field);
        }
        r.left = px(24);
        format = DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX;
    } else {
        COLORREF fill = hover && enabled ? colors.hover : colors.button;
        if (enabled && part != Neutral) {
            fill = part == Danger ? colors.danger : colors.primary;
            text = RGB(255,255,255);
            if (hover) fill = RGB(GetRValue(fill)*9/10,GetGValue(fill)*9/10,GetBValue(fill)*9/10);
        }
        if (down) InflateRect(&r, -px(1), -px(1));
        rounded(dc,r,8,fill);
    }
    wchar_t label[256];
    GetWindowTextW(window,label,256);
    auto old = SelectObject(dc,body);
    SetTextColor(dc,text);
    SetBkMode(dc,TRANSPARENT);
    DrawTextW(dc,label,-1,&r,format);
    if (focus && !(SendMessageW(window,WM_QUERYUISTATE,0,0) & UISF_HIDEFOCUS)) {
        InflateRect(&r,-px(3),-px(3));
        DrawFocusRect(dc,&r);
    }
    SelectObject(dc,old);
}

LRESULT CALLBACK controlProc(HWND window, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR value) {
    auto part = Part(value & 0xff);
    bool hover = (value & 0x100) != 0;
    switch (msg) {
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: case WM_PRINTCLIENT: {
        PAINTSTRUCT ps{};
        HDC dc = msg == WM_PAINT ? BeginPaint(window,&ps) : reinterpret_cast<HDC>(wp);
        drawControl(window,dc,part,hover);
        if (msg == WM_PAINT) EndPaint(window,&ps);
        return 0;
    }
    case WM_MOUSEMOVE:
        if (!hover) {
            TRACKMOUSEEVENT e{sizeof(e), TME_LEAVE, window, 0};
            TrackMouseEvent(&e);
            SetWindowSubclass(window,controlProc,id,part|0x100);
            InvalidateRect(window,nullptr,FALSE);
        }
        break;
    case WM_MOUSELEAVE:
        SetWindowSubclass(window,controlProc,id,part);
        InvalidateRect(window,nullptr,FALSE);
        break;
    case WM_SETFOCUS: case WM_KILLFOCUS: case BM_SETCHECK: case BM_SETSTATE:
    case WM_LBUTTONUP: case WM_LBUTTONDOWN: case WM_ENABLE: case WM_SETTEXT:
    case PBM_SETPOS: case PBM_DELTAPOS: case PBM_STEPIT:
        InvalidateRect(window,nullptr,FALSE);
        break;
    case WM_NCDESTROY: RemoveWindowSubclass(window,controlProc,id); break;
    }
    return DefSubclassProc(window,msg,wp,lp);
}

LRESULT CALLBACK surfaceProc(HWND window, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR) {
    HDC dc = reinterpret_cast<HDC>(wp);
    if (msg == WM_ERASEBKGND) {
        RECT r;
        GetClientRect(window,&r);
        FillRect(dc,&r,background);
        if (window == page && pathEdit) {
            GetWindowRect(pathEdit,&r);
            MapWindowPoints(nullptr,window,reinterpret_cast<POINT*>(&r),2);
            InflateRect(&r,px(10),px(6));
            rounded(dc,r,8,GetFocus() == pathEdit ? colors.primary : colors.border);
            InflateRect(&r,-px(1),-px(1));
            rounded(dc,r,7,colors.field);
        }
        return 1;
    }
    if (msg == WM_CTLCOLORSTATIC || msg == WM_CTLCOLOREDIT || msg == WM_CTLCOLORBTN) {
        HWND child = reinterpret_cast<HWND>(lp);
        bool input = child == pathEdit;
        auto face = reinterpret_cast<HFONT>(SendMessageW(child,WM_GETFONT,0,0));
        SetTextColor(dc, !input && (face == codeFont || face == captionFont) ? colors.muted : colors.text);
        SetBkColor(dc,input ? colors.field : colors.surface);
        return reinterpret_cast<LRESULT>(input ? field : background);
    }
    if (msg == WM_NCDESTROY) RemoveWindowSubclass(window,surfaceProc,id);
    return DefSubclassProc(window,msg,wp,lp);
}

void control(HWND item, Part style, int x, int y, int w, int h) {
    if (!item) return;
    move(item,x,y,w,h);
    SendMessageW(item,WM_SETFONT,reinterpret_cast<WPARAM>(body),FALSE);
    SetWindowSubclass(item,controlProc,1,style);
}

void label(const wstring& text, HFONT font, int y, int height, bool center=true) {
    HWND item = CreateWindowExW(0,L"STATIC",text.c_str(),WS_VISIBLE|WS_CHILD|SS_NOPREFIX|
        (center ? SS_CENTER : SS_LEFT),0,0,0,0,page,nullptr,nullptr,nullptr);
    move(item,28,y,404,height);
    SendMessageW(item,WM_SETFONT,reinterpret_cast<WPARAM>(font),FALSE);
}

UINT_PTR onUnload(NSPIM event) {
    if (event == NSPIM_UNLOAD && graphicsToken) {
        for (auto object : {body,titleFont,codeFont,captionFont}) DeleteObject(object);
        DeleteObject(background);
        DeleteObject(field);
        DestroyIcon(icon);
        Gdiplus::GdiplusShutdown(graphicsToken);
        graphicsToken = 0;
    }
    return 0;
}

void init(HWND window, HMODULE module, extra_parameters *extra) {
    if (graphicsToken) return;
    extra->RegisterPluginCallback(module,onUnload);
    Gdiplus::GdiplusStartupInput input;
    Gdiplus::GdiplusStartup(&graphicsToken,&input,nullptr);
    dpi = GetDpiForWindow(window);
    if (!dpi) dpi = 96;
    DWORD useLight=1, size=sizeof(useLight);
    RegGetValueW(HKEY_CURRENT_USER,L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"AppsUseLightTheme",RRF_RT_REG_DWORD,nullptr,&useLight,&size);
    BOOL isDark = !useLight;
    DwmSetWindowAttribute(window,20,&isDark,sizeof(isDark));
    colors = isDark ? dark : light;
    auto font = [](int height,int weight,const wchar_t *name) {
        return CreateFontW(-px(height),0,0,0,weight,0,0,0,DEFAULT_CHARSET,0,0,CLEARTYPE_QUALITY,0,name);
    };
    body = font(13,400,L"Microsoft YaHei UI");
    titleFont = font(18,600,L"Microsoft YaHei UI");
    codeFont = font(15,500,L"Consolas");
    captionFont = font(12,400,L"Microsoft YaHei UI");
    background = CreateSolidBrush(colors.surface);
    field = CreateSolidBrush(colors.field);
    icon = static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(103),
        IMAGE_ICON,px(64),px(64),LR_DEFAULTCOLOR));
    SetWindowSubclass(window,surfaceProc,1,0);
}

void arrange(HWND root, Args args) {
    auto mode = args.text();
    page = args.handle();
    pathEdit = nullptr;
    auto title = args.text(), code = args.text(), hint = args.text();
    auto action = args.text(), cancel = args.text();
    const bool setup = mode == L"setup", remove = mode == L"remove", progress = mode == L"progress";
    const int height = setup ? 457 : remove ? 387 : progress ? 293 : 310;
    HWND next = GetDlgItem(root,IDOK), back = GetDlgItem(root,IDCANCEL);
    for (HWND child=GetWindow(root,GW_CHILD); child; child=GetWindow(child,GW_HWNDNEXT)) {
        if (child != page && child != next && child != back) ShowWindow(child,SW_HIDE);
    }
    RECT rc{0,0,px(460),px(height)};
    AdjustWindowRectExForDpi(&rc,GetWindowLongW(root,GWL_STYLE),FALSE,GetWindowLongW(root,GWL_EXSTYLE),dpi);
    RECT old;
    GetWindowRect(root,&old);
    MONITORINFO monitor{sizeof(monitor)};
    GetMonitorInfoW(MonitorFromWindow(root,MONITOR_DEFAULTTONEAREST),&monitor);
    int w=rc.right-rc.left,h=rc.bottom-rc.top;
    int x=(old.left+old.right-w)/2, y=(old.top+old.bottom-h)/2;
    x = max(monitor.rcWork.left,min(x,monitor.rcWork.right-w));
    y = max(monitor.rcWork.top,min(y,monitor.rcWork.bottom-h));
    SetWindowPos(root,nullptr,x,y,w,h,SWP_NOZORDER|SWP_NOACTIVATE);
    SetWindowSubclass(page,surfaceProc,1,0);
    move(page,0,0,460,progress ? height : height-66);
    if (progress) {
        for (HWND child=GetWindow(page,GW_CHILD); child; child=GetWindow(child,GW_HWNDNEXT))
            ShowWindow(child,SW_HIDE);
    }
    auto logo = CreateWindowExW(0,L"STATIC",nullptr,WS_CHILD|WS_VISIBLE|SS_ICON|SS_REALSIZECONTROL,
        px(198),px(23),px(64),px(64),page,nullptr,nullptr,nullptr);
    SendMessageW(logo,STM_SETICON,reinterpret_cast<WPARAM>(icon),0);
    label(title,titleFont,99,26);
    label(code,codeFont,132,21);
    label(hint,body,163,37);
    if (setup || remove) {
        label(args.text(),captionFont,203,20,false);
        pathEdit = args.handle();
        HWND browse = args.handle();
        SetWindowLongW(pathEdit,GWL_STYLE,GetWindowLongW(pathEdit,GWL_STYLE)&~WS_BORDER);
        SetWindowLongW(pathEdit,GWL_EXSTYLE,GetWindowLongW(pathEdit,GWL_EXSTYLE)&~WS_EX_CLIENTEDGE);
        SendMessageW(pathEdit,WM_SETFONT,reinterpret_cast<WPARAM>(captionFont),FALSE);
        SetWindowPos(pathEdit,HWND_TOP,px(38),px(235),px(browse ? 304 : 384),px(19),SWP_NOACTIVATE|SWP_NOZORDER|SWP_FRAMECHANGED);
        if (setup) {
            control(browse,Neutral,361,227,71,34);
            control(args.handle(),Check,28,277,205,26);
            control(args.handle(),Check,238,277,194,26);
            control(args.handle(),Check,28,311,404,26);
            label(args.text(),captionFont,344,41,false);
        } else {
            label(args.text(),body,285,36);
        }
    } else if (progress) {
        HWND bar=GetDlgItem(page,1004);
        control(bar,Progress,40,214,380,7);
        ShowWindow(bar,SW_SHOWNA);
        HWND status=GetDlgItem(page,1006);
        SetWindowLongW(status,GWL_STYLE,SS_CENTER|SS_ENDELLIPSIS|WS_CHILD|WS_VISIBLE|SS_NOPREFIX);
        SendMessageW(status,WM_SETFONT,reinterpret_cast<WPARAM>(captionFont),FALSE);
        move(status,30,237,400,25);
    } else if (mode == L"finish") {
        HWND launch=args.handle();
        wchar_t text[128];
        int length=GetWindowTextW(launch,text,128);
        HDC dc=GetDC(launch);
        auto previous=SelectObject(dc,body);
        SIZE size{};
        GetTextExtentPoint32W(dc,text,length,&size);
        SelectObject(dc,previous);
        ReleaseDC(launch,dc);
        const int width=24+MulDiv(size.cx,96,dpi);
        control(launch,Check,(460-width)/2,203,width+3,26);
    }
    if (!progress) {
        SetWindowTextW(next,action.c_str());
        SetWindowTextW(back,cancel.c_str());
        control(next,remove ? Danger : Primary,328,height-55,104,33);
        control(back,Neutral,228,height-55,90,33);
    }
    ShowWindow(next,progress ? SW_HIDE : SW_SHOWNA);
    ShowWindow(back,setup || remove ? SW_SHOWNA : SW_HIDE);
    RedrawWindow(root,nullptr,nullptr,RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN);
}
} // namespace

extern "C" IMAGE_DOS_HEADER __ImageBase;
extern "C" void __cdecl Render(HWND window, int, wchar_t *, stack_t **stack, extra_parameters *extra) {
    init(window,reinterpret_cast<HMODULE>(&__ImageBase),extra);
    arrange(window,{stack});
}
