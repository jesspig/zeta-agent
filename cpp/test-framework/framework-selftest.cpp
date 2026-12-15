// 唯一 main：正常模式运行 lifecycle-scenarios.cpp 注册的场景套件，
// --intentional-failure 模式以显式注册构造 1 过 2 败的迷你套件并校验计数。
#include "test-framework.hpp"

#include <iostream>
#include <sstream>
#include <string>

namespace {

int runIntentionalSuite() {
  testfw::Registry::instance().clear();
  testfw::Registry::instance().add("intentional/pass_case", [] { EXPECT_TRUE(true); });
  testfw::Registry::instance().add("intentional/fail_case_expect", [] { EXPECT_TRUE(false); });
  testfw::Registry::instance().add("intentional/fail_case_eq", [] { EXPECT_EQ(1, 2); });

  std::ostringstream captured;
  std::streambuf* previous = std::cout.rdbuf(captured.rdbuf());
  const testfw::Summary summary = testfw::runAll("");
  std::cout.rdbuf(previous);
  const std::string output = captured.str();
  std::cout << output;

  const bool countsOk = summary.pass == 1 && summary.fail == 2 && summary.total == 3;
  const bool summaryLineOk = output.find("SUMMARY pass=1 fail=2 total=3") != std::string::npos;
  if (countsOk && summaryLineOk) {
    std::cout << "SELFTEST_OK\n";
    return 0;
  }
  std::cout << "SELFTEST_FAIL\n";
  return 1;
}

}  // namespace

int main(int argc, char* argv[]) {
  std::string filter;
  bool intentionalFailure = false;
  const std::string filterPrefix = "--filter=";
  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    if (arg == "--intentional-failure") {
      intentionalFailure = true;
    } else if (arg.rfind(filterPrefix, 0) == 0) {
      filter = arg.substr(filterPrefix.size());
    }
  }

  if (intentionalFailure) {
    return runIntentionalSuite();
  }
  const testfw::Summary summary = testfw::runAll(filter);
  return summary.fail == 0 ? 0 : 1;
}
