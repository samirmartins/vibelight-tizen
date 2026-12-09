#pragma once
#include <algorithm>
#include <string_view>

namespace gateway {
// Shared by the Windows entry point and the actual option parser.
inline bool managedGatewayInvocation(int argc,const char* const* argv){
    if(argc<=1)return true;
    const bool explicitManaged=std::any_of(argv+1,argv+argc,[](const char* text){
        const std::string_view argument(text);return argument=="--manage"||argument=="--startup";});
    return explicitManaged||std::all_of(argv+1,argv+argc,[](const char* text){
        const std::string_view argument(text);return argument.starts_with("--port=")||argument.starts_with("--data-dir=");});
}
}
