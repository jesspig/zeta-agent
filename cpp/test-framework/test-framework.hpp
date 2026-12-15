// 最小 C++ 测试框架（header-only）：只做注册、断言、过滤、计数四件事，不预留其他特性。
#pragma once

#include <exception>
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace testfw {

class RequireFailure : public std::runtime_error {
public:
  explicit RequireFailure(const std::string& message) : std::runtime_error(message) {}
};

struct Summary {
  int pass = 0;
  int fail = 0;
  int total = 0;
};

class Registry {
public:
  using Fn = std::function<void()>;

  struct Entry {
    std::string name;
    Fn fn;
  };

  static Registry& instance() {
    static Registry registry;
    return registry;
  }

  void add(std::string name, Fn fn) {
    entries_.push_back(Entry{std::move(name), std::move(fn)});
  }

  void clear() { entries_.clear(); }

  const std::vector<Entry>& entries() const { return entries_; }

private:
  std::vector<Entry> entries_;
};

struct Collector {
  std::vector<std::string> failures;
};

inline Collector*& currentCollector() {
  thread_local Collector* current = nullptr;
  return current;
}

inline void noteExpectFailure(const char* file, int line, const std::string& message) {
  const std::string full = std::string(file) + ":" + std::to_string(line) + " " + message;
  if (Collector* collector = currentCollector()) {
    collector->failures.push_back(full);
    return;
  }
  throw RequireFailure(full);
}

struct Registrar {
  Registrar(const char* name, Registry::Fn fn) { Registry::instance().add(name, std::move(fn)); }
};

inline Summary runAll(const std::string& filter = "") {
  Summary summary;
  for (const auto& entry : Registry::instance().entries()) {
    if (!filter.empty() && entry.name.find(filter) == std::string::npos) {
      continue;
    }
    ++summary.total;
    Collector collector;
    Collector* previous = currentCollector();
    currentCollector() = &collector;
    std::string failure;
    try {
      entry.fn();
      if (!collector.failures.empty()) {
        failure = collector.failures.front();
      }
    } catch (const RequireFailure& error) {
      failure = error.what();
    } catch (const std::exception& error) {
      failure = error.what();
    } catch (...) {
      failure = "unknown exception";
    }
    currentCollector() = previous;
    if (failure.empty()) {
      ++summary.pass;
      std::cout << "PASS " << entry.name << "\n";
    } else {
      ++summary.fail;
      std::cout << "FAIL " << entry.name << " " << failure << "\n";
    }
  }
  std::cout << "SUMMARY pass=" << summary.pass << " fail=" << summary.fail << " total=" << summary.total << "\n";
  return summary;
}

}  // namespace testfw

#define TEST_CASE(name)                          \
  static void name();                            \
  [[maybe_unused]] static const ::testfw::Registrar kRegistrar_##name{#name, &name}; \
  static void name()

#define REQUIRE(cond)                                                                 \
  do {                                                                                \
    if (!(cond)) {                                                                    \
      throw ::testfw::RequireFailure(std::string(__FILE__) + ":" +                   \
                                     std::to_string(__LINE__) + " REQUIRE failed: " + \
                                     #cond);                                         \
    }                                                                                 \
  } while (0)

#define EXPECT_TRUE(cond)                                                   \
  do {                                                                      \
    if (!(cond)) {                                                          \
      ::testfw::noteExpectFailure(__FILE__, __LINE__,                       \
                                  std::string("EXPECT_TRUE failed: ") + #cond); \
    }                                                                       \
  } while (0)

#define EXPECT_EQ(left, right)                                              \
  do {                                                                      \
    auto&& leftValue = (left);                                              \
    auto&& rightValue = (right);                                            \
    if (!(leftValue == rightValue)) {                                       \
      ::testfw::noteExpectFailure(__FILE__, __LINE__,                       \
                                  std::string("EXPECT_EQ failed: ") + #left + " == " + #right); \
    }                                                                       \
  } while (0)
