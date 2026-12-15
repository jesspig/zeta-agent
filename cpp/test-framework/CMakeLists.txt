cmake_minimum_required(VERSION 3.20)
project(zeta-cpp-tests LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_executable(zeta-cpp-tests
  framework-selftest.cpp
  lifecycle-scenarios.cpp
)

if(NOT MSVC)
  target_compile_options(zeta-cpp-tests PRIVATE -Wall -Wextra)
endif()

enable_testing()

add_test(NAME scenarios COMMAND zeta-cpp-tests)
add_test(NAME selftest-intentional COMMAND zeta-cpp-tests --intentional-failure)
