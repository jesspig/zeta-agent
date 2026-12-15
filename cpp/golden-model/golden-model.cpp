// 金标准模型二进制：仅按冻结语料（IF-01）的可观察帧形实现最小 CLI 面，
// 供差异驱动 dual-binary 模式验证（T-08 步骤1 模型口径）。
// 本文件是测试模型而非产品实现：未覆盖语料子集以外的 argv 语义，
// 产品级 C++ 宿主（AC-08 全量/AC-09）尚不存在，不在此冒充。
#include <cstdio>
#include <string>
#include <vector>
#ifdef _WIN32
#include <windows.h>
#endif

namespace {

std::string jsonEscape(const std::string& text) {
  std::string out;
  out.reserve(text.size() + 8);
  for (const unsigned char ch : text) {
    switch (ch) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (ch < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", ch);
          out += buf;
        } else {
          out += static_cast<char>(ch);
        }
    }
  }
  return out;
}

std::string joinPrompt(const std::vector<std::string>& parts) {
  std::string out;
  for (std::size_t i = 0; i < parts.size(); i += 1) {
    if (i > 0) out += ' ';
    out += parts[i];
  }
  return out;
}

std::string stripSpaces(const std::string& text) {
  std::string out;
  for (const char ch : text) {
    if (ch != ' ' && ch != '\t') out += ch;
  }
  return out;
}

int failUnknownOption(const std::string& arg) {
  std::fprintf(stderr, "UNKNOWN_OPTION: %s\n", arg.c_str());
  return 2;
}

int failExclusive(const std::string& first, const std::string& second) {
  std::fprintf(stderr, "MUTUALLY_EXCLUSIVE_FLAGS: %s 与 %s 不能同时使用（每次调用只能选择一个运行模式）\n", first.c_str(), second.c_str());
  return 2;
}

int runRpc(const std::string& frame) {
  const std::string compact = stripSpaces(frame);
  if (compact.empty() || compact[0] != '{') {
    std::fprintf(stderr, "zeta: RPC 帧解析失败：invalid frame\n");
    return 1;
  }
  const std::string marker = "\"probe\":\"";
  const std::size_t at = compact.find(marker);
  if (at == std::string::npos) {
    std::fprintf(stderr, "zeta: RPC 帧解析失败：unsupported frame\n");
    return 1;
  }
  const std::size_t nameBegin = at + marker.size();
  const std::size_t nameEnd = compact.find('"', nameBegin);
  const std::string name = nameEnd == std::string::npos ? "" : compact.substr(nameBegin, nameEnd - nameBegin);
  if (name == "readiness" || name == "liveness") {
    std::printf("{\"type\":\"probe.result\",\"probe\":\"%s\",\"value\":true}\n", name.c_str());
    return 0;
  }
  std::printf("{\"type\":\"probe.result\",\"probe\":\"%s\",\"error\":\"UNKNOWN_PROBE\"}\n", name.c_str());
  return 0;
}

}  // namespace

int appMain(const std::vector<std::string>& argv) {
  const int argc = static_cast<int>(argv.size());
  std::string mode;
  std::string modeFlag;
  std::string rpcFrame;
  bool version = false;
  std::vector<std::string> promptParts;
  for (int i = 1; i < argc; i += 1) {
    const std::string arg = argv[i];
    const bool isMode = arg == "--headless" || arg == "--print" || arg == "--json" || arg == "--rpc";
    if (isMode) {
      if (!modeFlag.empty()) return failExclusive(modeFlag, arg);
      modeFlag = arg;
      if (arg == "--json") {
        mode = "json";
      } else if (arg == "--rpc") {
        mode = "rpc";
        if (i + 1 < argc) { rpcFrame = argv[++i]; }
      } else {
        mode = "print";
      }
      continue;
    }
    if (arg == "--version" || arg == "-v") { version = true; continue; }
    if (arg.rfind("--", 0) == 0) return failUnknownOption(arg);
    promptParts.push_back(arg);
  }
  if (version && mode.empty()) {
    std::printf("zeta 0.1.0\n");
    return 0;
  }
  const std::string prompt = joinPrompt(promptParts);
  if (mode == "rpc") return runRpc(rpcFrame);
  if (mode == "json") {
    const std::string p = jsonEscape(prompt);
    const std::string echo = jsonEscape("[echo] " + prompt);
    std::printf("{\"type\":\"agent_start\"}\n");
    std::printf("{\"type\":\"turn_start\"}\n");
    std::printf("{\"type\":\"message_start\",\"message\":{\"role\":\"user\",\"content\":\"%s\"}}\n", p.c_str());
    std::printf("{\"type\":\"message_end\",\"message\":{\"role\":\"user\",\"content\":\"%s\"}}\n", p.c_str());
    std::printf("{\"type\":\"message_start\",\"message\":{\"role\":\"assistant\",\"content\":\"\"}}\n");
    std::printf("{\"type\":\"message_update\",\"message\":{\"role\":\"assistant\",\"content\":\"%s\"},\"assistantMessageEvent\":{\"type\":\"text_delta\",\"delta\":\"%s\"}}\n", echo.c_str(), echo.c_str());
    std::printf("{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":\"%s\"}}\n", echo.c_str());
    std::printf("{\"type\":\"turn_end\",\"message\":{\"role\":\"assistant\",\"content\":\"%s\"},\"toolResults\":[]}\n", echo.c_str());
    std::printf("{\"type\":\"agent_end\",\"messages\":[{\"role\":\"user\",\"content\":\"%s\"},{\"role\":\"assistant\",\"content\":\"%s\"}]}\n", p.c_str(), echo.c_str());
    return 0;
  }
  std::printf("user: %s\n", prompt.c_str());
  std::printf("assistant: [echo] %s\n", prompt.c_str());
  return 0;
}

#ifdef _WIN32
int wmain(int argc, wchar_t* argv[]) {
  std::vector<std::string> args;
  args.reserve(static_cast<std::size_t>(argc));
  for (int i = 0; i < argc; i += 1) {
    const int needed = WideCharToMultiByte(CP_UTF8, 0, argv[i], -1, nullptr, 0, nullptr, nullptr);
    std::string converted(static_cast<std::size_t>(needed > 0 ? needed - 1 : 0), '\0');
    if (needed > 1) WideCharToMultiByte(CP_UTF8, 0, argv[i], -1, converted.data(), needed, nullptr, nullptr);
    args.push_back(converted);
  }
  return appMain(args);
}
#else
int main(int argc, char* argv[]) {
  return appMain(std::vector<std::string>(argv, argv + argc));
}
#endif

