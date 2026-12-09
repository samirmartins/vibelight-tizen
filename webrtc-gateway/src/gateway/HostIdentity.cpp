#include "gateway/HostIdentity.h"
#include "gateway/PrivateRuntimeFile.h"
#include <memory>
#include <stdexcept>
#include <nlohmann/json.hpp>
#include <openssl/pem.h>
#include <openssl/rand.h>
#include <openssl/rsa.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>

namespace gateway {
namespace {
template<class T,auto Free> using Pointer=std::unique_ptr<T,decltype(Free)>;
[[noreturn]] void fail(){throw std::runtime_error("Gateway TLS identity is unavailable or invalid; existing files were preserved");}
std::string hex(const unsigned char* bytes,std::size_t size){constexpr char chars[]="0123456789abcdef";std::string result;
    for(std::size_t i=0;i<size;++i){result+=chars[bytes[i]>>4];result+=chars[bytes[i]&15];}return result;}
std::string digest(std::string_view text){unsigned char bytes[32];unsigned size=0;
    if(EVP_Digest(text.data(),text.size(),bytes,&size,EVP_sha256(),nullptr)!=1||size!=32)fail();return hex(bytes,size);}
std::string createBundle(const std::string& password){
    Pointer<EVP_PKEY,EVP_PKEY_free> key(EVP_RSA_gen(2048),EVP_PKEY_free);
    Pointer<X509,X509_free> cert(X509_new(),X509_free);unsigned char serial[16];
    if(!key||!cert||RAND_bytes(serial,sizeof(serial))!=1)fail();serial[0]&=0x7f;serial[0]|=1;
    Pointer<BIGNUM,BN_free> number(BN_bin2bn(serial,sizeof(serial),nullptr),BN_free);
    if(!number||!BN_to_ASN1_INTEGER(number.get(),X509_get_serialNumber(cert.get()))||X509_set_version(cert.get(),2)!=1||
       !X509_gmtime_adj(X509_getm_notBefore(cert.get()),-300)||!X509_gmtime_adj(X509_getm_notAfter(cert.get()),60L*60*24*365*10)||
       X509_set_pubkey(cert.get(),key.get())!=1)fail();
    auto* name=X509_get_subject_name(cert.get());constexpr unsigned char commonName[]="VibeLight WebRTC Gateway";
    if(X509_NAME_add_entry_by_txt(name,"CN",MBSTRING_ASC,commonName,-1,-1,0)!=1||X509_set_issuer_name(cert.get(),name)!=1)fail();
    Pointer<X509_EXTENSION,X509_EXTENSION_free> basic(X509V3_EXT_conf_nid(nullptr,nullptr,NID_basic_constraints,const_cast<char*>("critical,CA:FALSE")),X509_EXTENSION_free);
    if(!basic||X509_add_ext(cert.get(),basic.get(),-1)!=1||X509_sign(cert.get(),key.get(),EVP_sha256())<=0)fail();
    Pointer<BIO,BIO_free> output(BIO_new(BIO_s_mem()),BIO_free);
    if(!output||PEM_write_bio_X509(output.get(),cert.get())!=1||PEM_write_bio_PKCS8PrivateKey(output.get(),key.get(),EVP_aes_256_cbc(),
        const_cast<char*>(password.data()),static_cast<int>(password.size()),nullptr,nullptr)!=1)fail();
    char* bytes=nullptr;const auto size=BIO_get_mem_data(output.get(),&bytes);if(size<=0)fail();return {bytes,static_cast<std::size_t>(size)};
}
std::string validate(std::string_view bundle,const std::string& password){
    Pointer<BIO,BIO_free> input(BIO_new_mem_buf(bundle.data(),static_cast<int>(bundle.size())),BIO_free);
    Pointer<X509,X509_free> cert(input?PEM_read_bio_X509(input.get(),nullptr,nullptr,nullptr):nullptr,X509_free);
    Pointer<EVP_PKEY,EVP_PKEY_free> key(input?PEM_read_bio_PrivateKey(input.get(),nullptr,nullptr,const_cast<char*>(password.c_str())):nullptr,EVP_PKEY_free);
    if(!cert||!key||X509_check_private_key(cert.get(),key.get())!=1||X509_verify(cert.get(),key.get())!=1||
        X509_cmp_current_time(X509_get0_notBefore(cert.get()))>=0||X509_cmp_current_time(X509_get0_notAfter(cert.get()))<=0||
        bundle.find("BEGIN ENCRYPTED PRIVATE KEY")==std::string_view::npos)fail();
    unsigned char bytes[32];unsigned size=0;if(!X509_digest(cert.get(),EVP_sha256(),bytes,&size)||size!=32)fail();return hex(bytes,size);
}
HostIdentity readIdentity(const std::filesystem::path& directory){
    ensurePrivateRuntimeDirectory(directory);
    const auto bundle=readRestrictedRuntimeFile(directory/"identity.pem"),secret=readPrivateRuntimeFile(directory/"password.private");
    if(!bundle||!secret)fail();
    try{const auto record=nlohmann::json::parse(*secret);const auto password=record.at("password").get<std::string>();
        if(record.size()!=3||record.at("version")!=1||password.size()!=64||password.find_first_not_of("0123456789abcdef")!=std::string::npos||
            record.at("digest")!=digest(*bundle))fail();
        return {directory/"identity.pem",password,validate(*bundle,password)};
    }catch(...){fail();}
}
}
HostIdentity HostIdentity::loadOrCreate(const std::filesystem::path& root){
    ensurePrivateRuntimeDirectory(root);PrivateRuntimeLock lock(root/"identity.lock");
    const auto directory=root/"tls",staging=root/"tls-initializing";
    if(!std::filesystem::exists(directory)){
        // Never silently replace partial setup or an identity already trusted by a TV.
        if(std::filesystem::exists(staging))fail();ensurePrivateRuntimeDirectory(staging);
        unsigned char random[32];if(RAND_priv_bytes(random,sizeof(random))!=1)fail();const auto password=hex(random,sizeof(random));
        const auto bundle=createBundle(password);validate(bundle,password);
        writeRestrictedRuntimeFile(staging/"identity.pem",bundle);
        writePrivateRuntimeFile(staging/"password.private",nlohmann::json{{"version",1},{"password",password},{"digest",digest(bundle)}}.dump());
        std::filesystem::rename(staging,directory);
    }
    return readIdentity(directory);
}
IdentityRecovery HostIdentity::recoverInterruptedSetup(const std::filesystem::path& root){
    ensurePrivateRuntimeDirectory(root);PrivateRuntimeLock lock(root/"identity.lock");
    const auto directory=root/"tls",staging=root/"tls-initializing";
    // Never reset a final identity or silently change an established trust boundary.
    if(std::filesystem::exists(directory)){readIdentity(directory);return IdentityRecovery::Unchanged;}
    if(std::filesystem::exists(root/"tvs.private")||
       (std::filesystem::exists(root/"sunshine")&&!std::filesystem::is_empty(root/"sunshine")))fail();
    if(!std::filesystem::exists(staging))return IdentityRecovery::Unchanged;
    ensurePrivateRuntimeDirectory(staging);
    bool complete=false;try{readIdentity(staging);complete=true;}catch(...){/* Preserve incomplete setup for explicit recovery. */}
    if(complete){std::filesystem::rename(staging,directory);return IdentityRecovery::Completed;}
    unsigned char suffix[16];if(RAND_bytes(suffix,sizeof(suffix))!=1)fail();
    const auto preserved=root/("incomplete-setup-"+hex(suffix,sizeof(suffix)));
    if(std::filesystem::exists(preserved))fail();
    std::filesystem::rename(staging,preserved);
    return IdentityRecovery::PreservedIncomplete;
}
}
