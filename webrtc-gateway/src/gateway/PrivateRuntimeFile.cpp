#include "gateway/PrivateRuntimeFile.h"
#include <array>
#include <filesystem>
#include <stdexcept>
#include <vector>
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <wincrypt.h>
#include <sddl.h>
#include <aclapi.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <unistd.h>
#endif

namespace gateway {
namespace {
constexpr std::size_t MaxFile = 65536;
[[noreturn]] void fail() { throw std::runtime_error("Private TV trust storage is unavailable or invalid"); }
#ifdef _WIN32
struct Handle {
    HANDLE value = INVALID_HANDLE_VALUE;
    ~Handle() { if (value != INVALID_HANDLE_VALUE && value != nullptr) CloseHandle(value); }
};
struct LocalMemory {
    void* value = nullptr;
    ~LocalMemory() { if (value) LocalFree(value); }
};
struct UserAcl {
    LocalMemory descriptor;
    SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), nullptr, FALSE};
    UserAcl(bool inherit = false) {
        Handle token;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value)) fail();
        DWORD size = 0;
        GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
        std::vector<unsigned char> data(size);
        if (!size || !GetTokenInformation(token.value, TokenUser, data.data(), size, &size)) fail();
        LocalMemory sid;
        if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid,
                                    reinterpret_cast<LPWSTR*>(&sid.value))) fail();
        const std::wstring flags = inherit ? L"OICI" : L"";
        const std::wstring sddl = L"D:P(A;" + flags + L";FA;;;SY)(A;" + flags + L";FA;;;" +
            std::wstring(static_cast<wchar_t*>(sid.value)) + L")";
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1,
                reinterpret_cast<PSECURITY_DESCRIPTOR*>(&descriptor.value), nullptr)) fail();
        attributes.lpSecurityDescriptor = descriptor.value;
    }
};
#else
struct Handle {
    int value = -1;
    ~Handle() { if (value >= 0) ::close(value); }
};
void checkFile(int fd) {
    struct stat status{};
    if (fstat(fd, &status) || !S_ISREG(status.st_mode) || status.st_uid != geteuid() ||
        (status.st_mode & 0077) || status.st_nlink != 1 || status.st_size > MaxFile) fail();
}
#endif
}

std::optional<std::string> readRestrictedRuntimeFile(const std::filesystem::path& path) {
#ifdef _WIN32
    Handle file{CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, nullptr)};
    if (file.value == INVALID_HANDLE_VALUE) {
        if (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND) return std::nullopt;
        fail();
    }
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(file.value, &info) ||
        (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) ||
        info.nNumberOfLinks != 1 || info.nFileSizeHigh || info.nFileSizeLow > MaxFile) fail();
    std::vector<unsigned char> bytes(info.nFileSizeLow);
    DWORD count = 0;
    if (bytes.empty() || !ReadFile(file.value, bytes.data(), bytes.size(), &count, nullptr) ||
        count != bytes.size()) fail();
    return std::string(reinterpret_cast<char*>(bytes.data()),bytes.size());
#else
    Handle file{::open(path.c_str(), O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)};
    if (file.value < 0) { if (errno == ENOENT) return std::nullopt; fail(); }
    checkFile(file.value);
    std::string result;
    std::array<char, 4096> buffer{};
    for (;;) {
        const auto count = ::read(file.value, buffer.data(), buffer.size());
        if (count < 0) { if (errno == EINTR) continue; fail(); }
        if (!count) break;
        result.append(buffer.data(), count);
        if (result.size() > MaxFile) fail();
    }
    return result;
#endif
}

std::optional<std::string> readPrivateRuntimeFile(const std::filesystem::path& path) {
    const auto bytes=readRestrictedRuntimeFile(path);
    if (!bytes) return {};
#ifdef _WIN32
    DATA_BLOB input{static_cast<DWORD>(bytes->size()),reinterpret_cast<BYTE*>(const_cast<char*>(bytes->data()))}, output{};
    if (!CryptUnprotectData(&input,nullptr,nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&output)) fail();
    LocalMemory memory{output.pbData};
    if (output.cbData>MaxFile) fail();
    return std::string(reinterpret_cast<char*>(output.pbData),output.cbData);
#else
    return bytes;
#endif
}

void writeRestrictedRuntimeFile(const std::filesystem::path& path, std::string_view text) {
    if (path.empty() || text.empty() || text.size() > MaxFile) fail();
    // A fixed, exclusively-created sibling prevents overwriting another process's temp file.
    auto temporary = path;
    temporary += ".pending";
    bool created = false;
    try {
#ifdef _WIN32
        UserAcl acl;
        {
            Handle file{CreateFileW(temporary.c_str(), GENERIC_WRITE, 0, &acl.attributes,
                                    CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr)};
            if (file.value == INVALID_HANDLE_VALUE) fail();
            created = true;
            DWORD count = 0;
            if (!WriteFile(file.value, text.data(), static_cast<DWORD>(text.size()), &count, nullptr) ||
                count != text.size() || !FlushFileBuffers(file.value)) fail();
        }
        if (!MoveFileExW(temporary.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) fail();
#else
        {
            Handle file{::open(temporary.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600)};
            if (file.value < 0) fail();
            created = true;
            checkFile(file.value);
            std::size_t offset = 0;
            while (offset < text.size()) {
                const auto count = ::write(file.value, text.data() + offset, text.size() - offset);
                if (count < 0 && errno == EINTR) continue;
                if (count <= 0) fail();
                offset += count;
            }
            if (fsync(file.value)) fail();
        }
        if (::rename(temporary.c_str(), path.c_str())) fail();
#endif
    } catch (...) {
        if (created) { std::error_code ignored; std::filesystem::remove(temporary, ignored); }
        throw;
    }
}

void writePrivateRuntimeFile(const std::filesystem::path& path, std::string_view text) {
    if (text.empty()||text.size()>16384) fail();
#ifdef _WIN32
    DATA_BLOB input{static_cast<DWORD>(text.size()),reinterpret_cast<BYTE*>(const_cast<char*>(text.data()))}, output{};
    if (!CryptProtectData(&input,L"VibeLight private runtime",nullptr,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&output)) fail();
    LocalMemory memory{output.pbData};
    writeRestrictedRuntimeFile(path,std::string_view(reinterpret_cast<char*>(output.pbData),output.cbData));
#else
    writeRestrictedRuntimeFile(path,text);
#endif
}

void repairPrivateRuntimeDirectory(const std::filesystem::path& path) {
#ifdef _WIN32
    (void)path;
#else
    Handle directory{::open(path.c_str(),O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC)};
    struct stat info{};
    if (directory.value>=0&&!fstat(directory.value,&info)&&info.st_uid==geteuid()&&(info.st_mode&0077))
        (void)::fchmod(directory.value,0700);
#endif
}

void ensurePrivateRuntimeDirectory(const std::filesystem::path& path) {
#ifdef _WIN32
    UserAcl acl(true);
    if (!CreateDirectoryW(path.c_str(),&acl.attributes)&&GetLastError()!=ERROR_ALREADY_EXISTS) fail();
    Handle directory{CreateFileW(path.c_str(),READ_CONTROL,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
        nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,nullptr)};
    BY_HANDLE_FILE_INFORMATION info{};
    if (directory.value==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(directory.value,&info)||
        !(info.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)||(info.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT)) fail();
    PSID owner=nullptr;PACL dacl=nullptr;LocalMemory descriptor;
    if (GetSecurityInfo(directory.value,SE_FILE_OBJECT,OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
        &owner,nullptr,&dacl,nullptr,reinterpret_cast<PSECURITY_DESCRIPTOR*>(&descriptor.value))!=ERROR_SUCCESS||!dacl) fail();
    // Compare ownership and each allowed SID with the freshly built user/SYSTEM ACL.
    BOOL present=FALSE,defaulted=FALSE;PACL expected=nullptr;
    if (!GetSecurityDescriptorDacl(acl.descriptor.value,&present,&expected,&defaulted)||!present) fail();
    void* userAce=nullptr;GetAce(expected,1,&userAce);
    const auto userSid=reinterpret_cast<PSID>(&static_cast<ACCESS_ALLOWED_ACE*>(userAce)->SidStart);
    if (!EqualSid(owner,userSid)) fail();
    for (DWORD i=0;i<dacl->AceCount;++i) {
        void* raw=nullptr;if (!GetAce(dacl,i,&raw)) fail();
        auto* ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
        if (ace->Header.AceType!=ACCESS_ALLOWED_ACE_TYPE) fail();
        const auto sid=reinterpret_cast<PSID>(&ace->SidStart);
        if (!EqualSid(sid,userSid)&&!IsWellKnownSid(sid,WinLocalSystemSid)) fail();
    }
#else
    // A new account has no ~/.config yet: its parents are made with the usual permissions, the gateway folder itself private.
    std::error_code parentError;std::filesystem::create_directories(path.parent_path(),parentError);
    if (::mkdir(path.c_str(),0700)&&errno!=EEXIST) fail();
    struct stat info{};if (lstat(path.c_str(),&info)||!S_ISDIR(info.st_mode)||info.st_uid!=geteuid()||(info.st_mode&0077)) fail();
#endif
}
PrivateRuntimeLock::PrivateRuntimeLock(const std::filesystem::path& path) {
#ifdef _WIN32
    UserAcl acl;
    Handle file{CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE,0,&acl.attributes,OPEN_ALWAYS,
                           FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,nullptr)};
    BY_HANDLE_FILE_INFORMATION info{};
    if(file.value==INVALID_HANDLE_VALUE||!GetFileInformationByHandle(file.value,&info)||
       (info.dwFileAttributes&(FILE_ATTRIBUTE_REPARSE_POINT|FILE_ATTRIBUTE_DIRECTORY))||info.nNumberOfLinks!=1)
        throw std::runtime_error("This private gateway folder is already in use or unavailable");
    handle_=reinterpret_cast<std::intptr_t>(file.value);file.value=INVALID_HANDLE_VALUE;
#else
    Handle file{::open(path.c_str(),O_RDWR|O_CREAT|O_NOFOLLOW|O_CLOEXEC,0600)};
    if(file.value<0)fail();checkFile(file.value);
    if(flock(file.value,LOCK_EX|LOCK_NB))throw std::runtime_error("This private gateway folder is already in use");
    handle_=file.value;file.value=-1;
#endif
}
PrivateRuntimeLock::~PrivateRuntimeLock(){if(handle_==-1)return;
#ifdef _WIN32
    CloseHandle(reinterpret_cast<HANDLE>(handle_));
#else
    ::close(static_cast<int>(handle_));
#endif
}
}
