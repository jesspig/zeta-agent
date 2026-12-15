cmake_minimum_required(VERSION 3.20)
project(zeta-golden-model CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(zeta-golden-model golden-model.cpp)

if(WIN32)
  target_compile_options(zeta-golden-model PRIVATE -municode)
endif()
