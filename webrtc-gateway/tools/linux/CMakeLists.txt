# Builds the Linux gateway: a small top level for the gateway's CMakeLists.txt, which is written to be included.
#   cmake -S tools/linux -B build/linux -G Ninja -DCMAKE_PREFIX_PATH=/opt/libdatachannel && cmake --build build/linux
cmake_minimum_required(VERSION 3.22)
project(VibeLightGatewayLinux LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
include(CTest)
find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)
set(VIBELIGHT_BUILD_LINUX_HOST ON CACHE BOOL "" FORCE)
add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../.." gateway)
