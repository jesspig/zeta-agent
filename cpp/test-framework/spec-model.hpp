// 规格模型 fixture，非生产实现
// 依据 T-03 框架场景的可观察行为（状态名 ACTIVE/FAILED/PENDING、过期错误码
// CapabilityExpired、teardown 与 effect 清理计数、release/dispose 的幂等）
// 写成的同步模型：异步门控在测试侧被收敛为确定性的调用顺序，
// 本文件只供 cpp/test-framework 的场景移植测试作受试替身。
#pragma once

#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace specmodel {

enum class Phase { Pending, Active, Failed };

inline const char* phaseName(Phase phase) noexcept {
  switch (phase) {
    case Phase::Active:
      return "ACTIVE";
    case Phase::Failed:
      return "FAILED";
    case Phase::Pending:
      return "PENDING";
  }
  return "PENDING";
}

class CapabilityExpired : public std::runtime_error {
public:
  CapabilityExpired() : std::runtime_error("CapabilityExpired") {}
};

// 一次挂载或更新的计划：失败时 apply 已登记的 effect 须随回滚清理一次，
// 且不向外发布值；effect 只影响清理计数，不产生其他外部效果。
struct MountPlan {
  std::string value;
  bool failApply = false;
  bool withEffect = false;
};

struct ProviderState {
  Phase phase = Phase::Pending;
  std::string key;
  std::string currentValue;
  bool hasValue = false;
  bool generationLive = false;
  bool effectLive = false;
  int generation = 0;
  int teardownCount = 0;
  int effectCleanupCount = 0;
};

struct ConsumerState {
  Phase phase = Phase::Pending;
  std::string key;
  std::vector<std::string> seen;
  int teardownCount = 0;
  bool activeGeneration = false;
};

class SpecContext {
public:
  using ProviderHandle = std::shared_ptr<ProviderState>;
  using ConsumerHandle = std::shared_ptr<ConsumerState>;
  using ReleaseFn = std::function<void()>;

  ConsumerHandle mountConsumer(const std::string& key) {
    auto consumer = std::make_shared<ConsumerState>();
    consumer->key = key;
    consumers_.push_back(consumer);
    const auto it = values_.find(key);
    if (it != values_.end()) {
      activateConsumer(*consumer, it->second);
    }
    return consumer;
  }

  ProviderHandle mountProvider(const std::string& key, const MountPlan& plan) {
    auto provider = std::make_shared<ProviderState>();
    provider->key = key;
    providers_.push_back(provider);
    if (plan.failApply) {
      if (plan.withEffect) {
        provider->effectCleanupCount += 1;
      }
      provider->phase = Phase::Failed;
      return provider;
    }
    provider->phase = Phase::Active;
    provider->currentValue = plan.value;
    provider->hasValue = true;
    provider->generation = 1;
    provider->generationLive = true;
    provider->effectLive = plan.withEffect;
    publish(key, plan.value);
    return provider;
  }

  ReleaseFn provideValue(const std::string& key, const std::string& value) {
    publish(key, value);
    auto released = std::make_shared<bool>(false);
    return [this, key, value, released]() {
      if (*released) {
        return;
      }
      *released = true;
      const auto it = values_.find(key);
      if (it != values_.end() && it->second == value) {
        withdraw(key);
      }
    };
  }

  bool update(const ProviderHandle& provider, const MountPlan& plan) {
    if (!provider) {
      return false;
    }
    retireGeneration(*provider);
    if (plan.failApply) {
      provider->phase = Phase::Failed;
      withdraw(provider->key);
      return false;
    }
    provider->phase = Phase::Active;
    provider->currentValue = plan.value;
    provider->hasValue = true;
    provider->generation += 1;
    provider->generationLive = true;
    provider->effectLive = plan.withEffect;
    values_[provider->key] = plan.value;
    for (const auto& consumer : consumers_) {
      if (consumer->key == provider->key) {
        consumer->seen.push_back(plan.value);
        consumer->phase = Phase::Active;
        consumer->activeGeneration = true;
      }
    }
    return true;
  }

  std::string get(const std::string& key) const {
    const auto it = values_.find(key);
    if (it == values_.end()) {
      throw CapabilityExpired();
    }
    return it->second;
  }

  void dispose() {
    if (disposed_) {
      return;
    }
    disposed_ = true;
    for (const auto& provider : providers_) {
      retireGeneration(*provider);
    }
    values_.clear();
    for (const auto& consumer : consumers_) {
      if (consumer->activeGeneration) {
        consumer->teardownCount += 1;
        consumer->activeGeneration = false;
        consumer->phase = Phase::Pending;
      }
    }
  }

private:
  static void activateConsumer(ConsumerState& consumer, const std::string& value) {
    consumer.seen.push_back(value);
    consumer.phase = Phase::Active;
    consumer.activeGeneration = true;
  }

  void publish(const std::string& key, const std::string& value) {
    values_[key] = value;
    for (const auto& consumer : consumers_) {
      if (consumer->key == key && !consumer->activeGeneration) {
        activateConsumer(*consumer, value);
      }
    }
  }

  void withdraw(const std::string& key) {
    values_.erase(key);
    for (const auto& consumer : consumers_) {
      if (consumer->key == key && consumer->activeGeneration) {
        consumer->teardownCount += 1;
        consumer->activeGeneration = false;
        consumer->phase = Phase::Pending;
      }
    }
  }

  static void retireGeneration(ProviderState& provider) {
    if (!provider.generationLive) {
      return;
    }
    provider.teardownCount += 1;
    if (provider.effectLive) {
      provider.effectCleanupCount += 1;
      provider.effectLive = false;
    }
    provider.generationLive = false;
    provider.hasValue = false;
  }

  std::unordered_map<std::string, std::string> values_;
  std::vector<ProviderHandle> providers_;
  std::vector<ConsumerHandle> consumers_;
  bool disposed_ = false;
};

}  // namespace specmodel
