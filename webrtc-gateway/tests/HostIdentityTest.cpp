#include "gateway/HostIdentity.h"
#include "gateway/PrivateRuntimeFile.h"
#include <chrono>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <nlohmann/json.hpp>
namespace {
void require(bool value,const char* message){if(!value)throw std::runtime_error(message);}
template<class F>void rejects(F fn,const char* message){bool failed=false;try{fn();}catch(...){failed=true;}require(failed,message);}
}
int main(){const auto root=std::filesystem::current_path()/("synthetic-host-identity-"+std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    try{
        require(!std::filesystem::exists(root),"Fixture exists");gateway::ensurePrivateRuntimeDirectory(root);
        const auto first=gateway::HostIdentity::loadOrCreate(root),second=gateway::HostIdentity::loadOrCreate(root);
        require(first.fingerprint.size()==64&&first.fingerprint==second.fingerprint&&first.password==second.password,"Identity changed on restart");
        const auto bundle=gateway::readRestrictedRuntimeFile(first.bundle);require(bundle&&bundle->find("ENCRYPTED PRIVATE KEY")!=std::string::npos&&bundle->find(first.password)==std::string::npos,"Private key is not encrypted");
        {gateway::PrivateRuntimeLock lock(root/"exclusive.lock");rejects([&]{gateway::PrivateRuntimeLock other(root/"exclusive.lock");},"Concurrent private-folder lock succeeded");}
        {gateway::PrivateRuntimeLock lock(root/"exclusive.lock");}
        gateway::ensurePrivateRuntimeDirectory(root/"another");const auto other=gateway::HostIdentity::loadOrCreate(root/"another");
        require(other.fingerprint!=first.fingerprint&&other.password!=first.password,"Generated identities repeated");
        const auto secret=gateway::readPrivateRuntimeFile(root/"tls/password.private");require(secret.has_value(),"Missing private credential");
#ifdef _WIN32
        const auto raw=gateway::readRestrictedRuntimeFile(root/"tls/password.private");require(raw&&raw->find(first.password)==std::string::npos,"Windows secret is not DPAPI protected");
#endif
        gateway::writeRestrictedRuntimeFile(first.bundle,*bundle+"tamper");
        rejects([&]{gateway::HostIdentity::loadOrCreate(root);},"Tampered bundle accepted");
        require(gateway::readPrivateRuntimeFile(root/"tls/password.private")==secret,"Tampering silently regenerated secret");
        gateway::writeRestrictedRuntimeFile(first.bundle,*bundle);auto wrong=nlohmann::json::parse(*secret);wrong["password"]=std::string(64,'0');
        gateway::writePrivateRuntimeFile(root/"tls/password.private",wrong.dump());rejects([&]{gateway::HostIdentity::loadOrCreate(root);},"Wrong encrypted-key password accepted");
        gateway::writePrivateRuntimeFile(root/"tls/password.private",*secret);require(gateway::HostIdentity::loadOrCreate(root).fingerprint==first.fingerprint,"Restored fixture did not validate");
        gateway::ensurePrivateRuntimeDirectory(root/"partial");gateway::ensurePrivateRuntimeDirectory(root/"partial/tls-initializing");
        rejects([&]{gateway::HostIdentity::loadOrCreate(root/"partial");},"Incomplete setup was silently replaced");
        require(std::filesystem::exists(root/"partial/tls-initializing"),"Partial identity was deleted");
        gateway::writeRestrictedRuntimeFile(root/"partial/tls-initializing/unfinished.txt","synthetic incomplete setup");
        require(gateway::HostIdentity::recoverInterruptedSetup(root/"partial")==gateway::IdentityRecovery::PreservedIncomplete,"Incomplete first setup not preserved");
        bool preserved=false;for(const auto& entry:std::filesystem::directory_iterator(root/"partial"))
            if(entry.path().filename().string().rfind("incomplete-setup-",0)==0)
                preserved=gateway::readRestrictedRuntimeFile(entry.path()/"unfinished.txt")=="synthetic incomplete setup";
        require(preserved,"Recovery lost original partial files");gateway::HostIdentity::loadOrCreate(root/"partial");
        require(gateway::HostIdentity::recoverInterruptedSetup(root)==gateway::IdentityRecovery::Unchanged&&
            gateway::HostIdentity::loadOrCreate(root).fingerprint==first.fingerprint,"Recovery changed a final identity");
        gateway::ensurePrivateRuntimeDirectory(root/"complete");
        const auto ready=gateway::HostIdentity::loadOrCreate(root/"complete");
        std::filesystem::rename(root/"complete/tls",root/"complete/tls-initializing");
        require(gateway::HostIdentity::recoverInterruptedSetup(root/"complete")==gateway::IdentityRecovery::Completed&&
            gateway::HostIdentity::loadOrCreate(root/"complete").fingerprint==ready.fingerprint,"Completed staging did not retain identity");
        gateway::ensurePrivateRuntimeDirectory(root/"trusted");gateway::ensurePrivateRuntimeDirectory(root/"trusted/tls-initializing");gateway::writePrivateRuntimeFile(root/"trusted/tvs.private","synthetic trust");
        rejects([&]{gateway::HostIdentity::recoverInterruptedSetup(root/"trusted");},"Recovery replaced established TV trust");
        require(std::filesystem::exists(root/"trusted/tls-initializing"),"Trusted incomplete setup moved");
        gateway::writeRestrictedRuntimeFile(first.bundle,*bundle+"tamper");
        rejects([&]{gateway::HostIdentity::recoverInterruptedSetup(root);},"Recovery replaced corrupt final identity");
        require(gateway::readRestrictedRuntimeFile(first.bundle)==*bundle+"tamper","Corrupt identity not preserved");
        gateway::writeRestrictedRuntimeFile(first.bundle,*bundle);
#ifndef _WIN32
        gateway::ensurePrivateRuntimeDirectory(root/"redirected");std::filesystem::create_directory_symlink(root/"tls",root/"redirected/tls-initializing");
        rejects([&]{gateway::HostIdentity::recoverInterruptedSetup(root/"redirected");},"Recovery accepted redirected staging");
#endif
        gateway::writePrivateRuntimeFile(root/"maximum.private",std::string(16384,'x'));
        require(gateway::readPrivateRuntimeFile(root/"maximum.private")==std::string(16384,'x'),"DPAPI overhead reduced the existing payload limit");
#ifndef _WIN32
        std::filesystem::create_symlink(root/"tls",root/"redirect");
        rejects([&]{gateway::ensurePrivateRuntimeDirectory(root/"redirect");},"Redirected private directory accepted");
#endif
        std::filesystem::remove_all(root);
        std::cout<<"Host identity: persistence, encrypted keys, exclusion, safe assisted recovery, tamper/redirect refusal and private storage limits passed\n";return 0;
    }catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}
}
