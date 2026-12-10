#include "gateway/WindowsTvApproval.h"
#include "gateway/WindowsUiStyle.h"
#include "WindowsResources.h"
#include "gateway/HostText.h"
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <openssl/pem.h>
#include <openssl/x509.h>
#include <cwchar>
#include <memory>
#include <stdexcept>

namespace gateway {
namespace {
enum PromptId { TitleId = 1000, SubtitleId, CodeLabelId, CountdownId, CertificateToggleId, CertificateId, NoteId };
struct Prompt {
    std::function<bool()> valid;
    std::atomic<bool>* stop;
    std::function<std::uint64_t()> remaining;
    std::string code;
    bool approved = false, showCertificate = false;
    winui::Style style;
    HWND window=nullptr;
    std::string t(const char* english)const{return hosttext::text(hosttext::activeLanguage(),english);}
    // The code boxes: one per character, the dash between the two halves drawn as text.
    RECT codeArea()const{RECT rect{};GetClientRect(window,&rect);return {style.px(48),style.px(150),rect.right-style.px(48),style.px(218)};}
    void countdown(){
        const auto ms=remaining?remaining():0;const auto seconds=static_cast<unsigned long long>((ms+999)/1000);
        wchar_t value[16]{};swprintf(value,16,L"%02llu:%02llu",seconds/60,seconds%60);
        const auto text=winui::wide(hosttext::format(t("Pairing closes in {0}"),{winui::utf8(value)}));
        SetWindowTextW(GetDlgItem(window,CountdownId),text.c_str());
    }
    void layout(){
        if(!window)return;RECT rect{};GetClientRect(window,&rect);
        const int width=MulDiv(rect.right,96,static_cast<int>(winui::windowDpi(window)));
        const int height=MulDiv(rect.bottom,96,static_cast<int>(winui::windowDpi(window)));
        const auto place=[&](int id,int x,int y,int w,int h,bool visible=true){style.place(GetDlgItem(window,id),x,y,w,h,visible);};
        place(TitleId,24,20,width-48,38);place(SubtitleId,24,62,width-48,24);
        place(CodeLabelId,48,116,width-96,22);
        place(CountdownId,48,232,width-300,22);place(CertificateToggleId,width-250,228,202,28);
        place(CertificateId,48,266,width-96,48,showCertificate);
        place(NoteId,24,height-96,width-48,24);
        place(IDCANCEL,width-322,height-58,120,36);place(IDOK,width-190,height-58,166,36);
        InvalidateRect(window,nullptr,TRUE);
    }
    void paintCode(HDC dc)const{
        const auto area=codeArea();std::wstring characters;
        for(const char character:code)characters+=static_cast<wchar_t>(character>='a'&&character<='f'?character-'a'+'A':character);
        const int count=static_cast<int>(characters.size());if(!count)return;
        const int gap=style.px(10),boxes=count-(characters.find(L'-')!=std::wstring::npos?1:0);
        const int dash=style.px(26),box=std::min(style.px(56),(static_cast<int>(area.right-area.left)-dash-gap*count)/std::max(1,boxes));
        int x=area.left;const auto oldFont=SelectObject(dc,style.font(winui::Style::Big));SetBkMode(dc,TRANSPARENT);
        const auto pen=CreatePen(PS_SOLID,1,style.accentColor());const auto field=CreateSolidBrush(style.fieldColor());
        const auto oldPen=SelectObject(dc,pen),oldBrush=SelectObject(dc,field);
        for(const wchar_t character:characters){
            RECT cell{x,area.top,x+(character==L'-'?dash:box),area.bottom};
            if(character!=L'-')RoundRect(dc,cell.left,cell.top,cell.right,cell.bottom,style.px(8),style.px(8));
            SetTextColor(dc,character==L'-'?style.mutedColor():style.textColor());
            const wchar_t text[2]{character,0};DrawTextW(dc,text,1,&cell,DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX);
            x=cell.right+gap;
        }
        SelectObject(dc,oldPen);SelectObject(dc,oldBrush);SelectObject(dc,oldFont);DeleteObject(pen);DeleteObject(field);
    }
};
LRESULT CALLBACK promptProcedure(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
    auto* prompt = reinterpret_cast<Prompt*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (message == WM_NCCREATE) {
        prompt = static_cast<Prompt*>(reinterpret_cast<CREATESTRUCTW*>(lParam)->lpCreateParams);
        prompt->window=window;
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(prompt));
    }
    if(prompt){LRESULT result;if(prompt->style.message(message,wParam,lParam,result))return result;}
    if(message==WM_ERASEBKGND)return 1;
    if(message==WM_PAINT&&prompt){
        PAINTSTRUCT paint{};HDC dc=BeginPaint(window,&paint);RECT rect{};GetClientRect(window,&rect);
        FillRect(dc,&rect,prompt->style.background());
        const RECT panel={prompt->style.px(24),prompt->style.px(104),rect.right-prompt->style.px(24),
            prompt->style.px(prompt->showCertificate?326:270)};
        prompt->style.panel(dc,panel);prompt->paintCode(dc);EndPaint(window,&paint);return 0;
    }
    if(message==WM_SIZE&&prompt){prompt->layout();return 0;}
    if(message==WM_DPICHANGED&&prompt){
        prompt->style.setDpi(HIWORD(wParam));prompt->style.fonts(window);
        const auto* rect=reinterpret_cast<RECT*>(lParam);
        SetWindowPos(window,nullptr,rect->left,rect->top,rect->right-rect->left,rect->bottom-rect->top,SWP_NOACTIVATE|SWP_NOZORDER);
        prompt->layout();return 0;
    }
    if (message == WM_TIMER && prompt) {
        if (prompt->stop->load() || !prompt->valid()) { DestroyWindow(window); return 0; }
        prompt->countdown(); return 0;
    }
    if (message == WM_COMMAND && prompt && LOWORD(wParam) == CertificateToggleId) {
        prompt->showCertificate = !prompt->showCertificate;
        const auto label = winui::wide(prompt->t(prompt->showCertificate ? "Hide PC certificate" : "Show PC certificate"));
        SetWindowTextW(GetDlgItem(window, CertificateToggleId), label.c_str());
        prompt->layout(); return 0;
    }
    if (message == WM_COMMAND && prompt && (LOWORD(wParam) == IDOK || LOWORD(wParam) == IDCANCEL)) {
        prompt->approved = LOWORD(wParam) == IDOK && !prompt->stop->load() && prompt->valid();
        DestroyWindow(window); return 0;
    }
    if (message == WM_DESTROY) { KillTimer(window,1);PostQuitMessage(0); return 0; }
    return DefWindowProcW(window, message, wParam, lParam);
}
bool ask(std::string_view fingerprint, Prompt& prompt, const std::function<void()>& ready) {
    const auto instance = GetModuleHandleW(nullptr);
    constexpr auto className = L"VibeLightTvApproval";
    WNDCLASSW wc{};
    wc.lpfnWndProc = promptProcedure; wc.hInstance = instance; wc.lpszClassName = className;
    wc.hIcon=LoadIconW(instance,MAKEINTRESOURCEW(VIBELIGHT_ICON_ID));
    wc.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    if (!RegisterClassW(&wc) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return false;
    const auto title = winui::wide(prompt.t("VibeLight WebRTC - Authorize TV"));
    const auto window = CreateWindowExW(WS_EX_DLGMODALFRAME|WS_EX_TOPMOST|WS_EX_APPWINDOW|WS_EX_CONTROLPARENT, className,
        title.c_str(), WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU,
        CW_USEDEFAULT, CW_USEDEFAULT, 680, 470, nullptr, nullptr, instance, &prompt);
    if (!window) return false;
    const winui::WindowScope cleanup{window};
    winui::darkTitleBar(window);
    prompt.style.setDpi(winui::windowDpi(window));
    SetWindowPos(window,nullptr,0,0,prompt.style.px(680),prompt.style.px(470),SWP_NOMOVE|SWP_NOACTIVATE|SWP_NOZORDER);
    const auto label=[&](int id,const std::string& text,winui::Style::Font font,bool panel=false){
        const auto value=winui::wide(text);prompt.style.add(window,L"STATIC",value.c_str(),SS_LEFT|SS_NOPREFIX,id,font,panel);};
    label(TitleId,prompt.t("Authorize this TV?"),winui::Style::Heading);
    label(SubtitleId,prompt.t("A TV on your network asked to connect to this PC."),winui::Style::Small);
    label(CodeLabelId,prompt.t("REQUEST CODE: it must match the code on the TV"),winui::Style::Small,true);
    label(CountdownId,"",winui::Style::Small,true);
    label(CertificateId,winui::utf8(winui::certificate(fingerprint)),winui::Style::Small,true);
    label(NoteId,prompt.t("Approve only a TV you are pairing right now."),winui::Style::Small);
    const auto toggle=winui::wide(prompt.t("Show PC certificate"));
    const auto certificate=prompt.style.add(window,L"BUTTON",toggle.c_str(),WS_TABSTOP|BS_OWNERDRAW,CertificateToggleId,winui::Style::Small,true);
    (void)certificate;
    const auto declineText=winui::wide(prompt.t("Decline")),allowText=winui::wide(prompt.t("Authorize TV"));
    const auto cancel=prompt.style.add(window,L"BUTTON",declineText.c_str(),WS_TABSTOP|BS_OWNERDRAW,IDCANCEL);
    const auto allow=prompt.style.add(window,L"BUTTON",allowText.c_str(),WS_TABSTOP|BS_OWNERDRAW,IDOK);
    SetPropW(allow,L"VibeLightPrimary",reinterpret_cast<HANDLE>(1));prompt.countdown();prompt.layout();
    if (!SetTimer(window, 1, 250, nullptr)) { DestroyWindow(window); return false; }
    try {
        if (prompt.stop->load() || !prompt.valid()) { DestroyWindow(window); return false; }
        ready(); // Announce the request before the local window can accept a click.
    } catch (...) { DestroyWindow(window); return false; }
    winui::showApproval(window,cancel);
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        if(message.message==WM_KEYDOWN&&message.wParam==VK_RETURN){
            SendMessageW(window,WM_COMMAND,GetFocus()==allow?IDOK:GetFocus()==certificate?CertificateToggleId:IDCANCEL,0);continue;
        }
        if (!IsDialogMessageW(window, &message)) { TranslateMessage(&message); DispatchMessageW(&message); }
    }
    if (IsWindow(window)) DestroyWindow(window);
    return prompt.approved;
}
}
WindowsTvApproval::WindowsTvApproval(const std::filesystem::path& certificate) {
    if (std::filesystem::file_size(certificate) > 65536) throw std::runtime_error("Invalid enrollment certificate");
    const std::unique_ptr<BIO, decltype(&BIO_free)> input(BIO_new_file(certificate.string().c_str(), "rb"), BIO_free);
    const std::unique_ptr<X509, decltype(&X509_free)> cert(input ? PEM_read_bio_X509(input.get(), nullptr, nullptr, nullptr) : nullptr, X509_free);
    unsigned char digest[EVP_MAX_MD_SIZE]{}; unsigned size = 0;
    if (!cert || !X509_digest(cert.get(), EVP_sha256(), digest, &size) || size != 32)
        throw std::runtime_error("Unable to identify the enrollment certificate");
    constexpr char hex[] = "0123456789abcdef";
    for (unsigned i = 0; i < size; ++i) { fingerprint_ += hex[digest[i] >> 4]; fingerprint_ += hex[digest[i] & 15]; }
}
WindowsTvApproval::~WindowsTvApproval() {
    shutdown();
}
void WindowsTvApproval::shutdown() {
    const std::lock_guard lock(mutex_);
    stop_.store(true);
    if (thread_.joinable()) thread_.join();
}
bool WindowsTvApproval::show(std::string code, std::function<bool()> valid, std::function<std::uint64_t()> remainingMs,
                             std::function<void()> ready, std::function<void(bool)> result) {
    const std::lock_guard lock(mutex_);
    if (!finished_.load() || stop_.load()) return false;
    if (thread_.joinable()) thread_.join();
    finished_.store(false);
    thread_ = std::thread([this, code = std::move(code), valid = std::move(valid), remainingMs = std::move(remainingMs),
                           ready = std::move(ready), result = std::move(result)] {
        try {
            Prompt prompt{valid, &stop_, remainingMs, code};
            const bool approved = ask(fingerprint_, prompt, ready);
            result(approved && !stop_.load() && valid());
        } catch (...) { try { result(false); } catch (...) {} }
        finished_.store(true);
    });
    return true;
}
}
