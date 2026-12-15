// 移植自 T-03 框架场景的可观察行为（见 spec-model.hpp）。
// 受试为规格模型 spec-model.hpp（规格模型 fixture，非生产实现），
// TS 侧的异步门控在 C++ 同步模型中收敛为确定的调用顺序：
// 先断言 PENDING，再发布提供值并断言消费者被激活。
#include "test-framework.hpp"

#include "spec-model.hpp"

#include <cstddef>
#include <string>
#include <vector>

namespace {

bool throwsExpired(const specmodel::SpecContext& ctx, const std::string& key) {
  try {
    (void)ctx.get(key);
  } catch (const specmodel::CapabilityExpired&) {
    return true;
  }
  return false;
}

}  // namespace

// 回滚成功路径：提供方激活后消费者见值，dispose 时 effect 清理与 teardown 各一次。
TEST_CASE(rollback_success) {
  specmodel::SpecContext ctx;
  const std::string key = "rollback-success";
  auto consumer = ctx.mountConsumer(key);
  EXPECT_EQ(std::string(specmodel::phaseName(consumer->phase)), std::string("PENDING"));
  EXPECT_TRUE(consumer->seen.empty());

  auto provider = ctx.mountProvider(key, specmodel::MountPlan{"mounted-v1", false, true});
  REQUIRE(provider->phase == specmodel::Phase::Active);
  EXPECT_EQ(std::string(specmodel::phaseName(provider->phase)), std::string("ACTIVE"));
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"mounted-v1"});
  EXPECT_EQ(ctx.get(key), std::string("mounted-v1"));
  EXPECT_EQ(provider->teardownCount, 0);
  EXPECT_EQ(provider->effectCleanupCount, 0);

  ctx.dispose();
  EXPECT_EQ(provider->effectCleanupCount, 1);
  EXPECT_EQ(provider->teardownCount, 1);
}

// 回滚失败路径：apply 中途失败回滚已登记的 effect 且不发布坏值，
// 同键随后以好提供方重新挂载成功，effect 清理总计仍只一次。
TEST_CASE(rollback_failure_remount) {
  specmodel::SpecContext ctx;
  const std::string key = "rollback-failure";
  auto consumer = ctx.mountConsumer(key);
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Pending);

  auto bad = ctx.mountProvider(key, specmodel::MountPlan{"bad-val", true, true});
  EXPECT_EQ(std::string(specmodel::phaseName(bad->phase)), std::string("FAILED"));
  EXPECT_EQ(bad->effectCleanupCount, 1);
  EXPECT_TRUE(throwsExpired(ctx, key));
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Pending);
  EXPECT_TRUE(consumer->seen.empty());

  auto good = ctx.mountProvider(key, specmodel::MountPlan{"good-val", false, false});
  REQUIRE(good->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"good-val"});
  EXPECT_EQ(ctx.get(key), std::string("good-val"));

  ctx.dispose();
  EXPECT_EQ(bad->effectCleanupCount, 1);
}

// 迟到提供：消费者先挂载处于 PENDING，提供方迟到后消费者被激活并见值。
TEST_CASE(late_provide_activates_pending) {
  specmodel::SpecContext ctx;
  const std::string key = "dependency-late";
  auto consumer = ctx.mountConsumer(key);
  REQUIRE(consumer->phase == specmodel::Phase::Pending);
  EXPECT_TRUE(consumer->seen.empty());

  auto provider = ctx.mountProvider(key, specmodel::MountPlan{"late-v1", false, true});
  REQUIRE(provider->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"late-v1"});
  EXPECT_EQ(provider->teardownCount, 0);
  EXPECT_EQ(provider->effectCleanupCount, 0);

  ctx.dispose();
  EXPECT_EQ(provider->effectCleanupCount, 1);
  EXPECT_EQ(provider->teardownCount, 1);
}

// 停止与恢复：release 双调只使消费者 teardown 一次，再次 provide 重新激活，
// dispose 双调不重复 teardown。
TEST_CASE(release_twice_and_reprovide) {
  specmodel::SpecContext ctx;
  const std::string key = "dependency-stop";
  auto consumer = ctx.mountConsumer(key);
  REQUIRE(consumer->phase == specmodel::Phase::Pending);

  auto release = ctx.provideValue(key, "one");
  REQUIRE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"one"});

  release();
  release();
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Pending);
  EXPECT_EQ(consumer->teardownCount, 1);
  EXPECT_TRUE(throwsExpired(ctx, key));

  auto releaseTwo = ctx.provideValue(key, "two");
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == (std::vector<std::string>{"one", "two"}));

  releaseTwo();
  ctx.dispose();
  ctx.dispose();
  EXPECT_EQ(consumer->teardownCount, 2);
}

// 更新成功：update 切换消费者可见值，旧一代 teardown 恰一次，generation 递增。
TEST_CASE(update_success_switches_value) {
  specmodel::SpecContext ctx;
  const std::string key = "reload-update";
  auto provider = ctx.mountProvider(key, specmodel::MountPlan{"v1", false, false});
  auto consumer = ctx.mountConsumer(key);
  REQUIRE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"v1"});
  const int generationBefore = provider->generation;

  EXPECT_TRUE(ctx.update(provider, specmodel::MountPlan{"v2", false, false}));
  EXPECT_EQ(std::string(specmodel::phaseName(provider->phase)), std::string("ACTIVE"));
  EXPECT_TRUE(provider->generation > generationBefore);
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == (std::vector<std::string>{"v1", "v2"}));
  EXPECT_EQ(ctx.get(key), std::string("v2"));
  EXPECT_EQ(provider->teardownCount, 1);

  ctx.dispose();
}

// 更新失败与恢复：失败后提供方 FAILED、消费者回 PENDING 且读值过期，
// 再次以好配置 update 后恢复 ACTIVE 并见新值。
TEST_CASE(update_failure_and_recovery) {
  specmodel::SpecContext ctx;
  const std::string key = "reload-update-failure";
  auto provider = ctx.mountProvider(key, specmodel::MountPlan{"v1", false, false});
  auto consumer = ctx.mountConsumer(key);
  REQUIRE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == std::vector<std::string>{"v1"});

  EXPECT_TRUE(!ctx.update(provider, specmodel::MountPlan{"bad-v2", true, false}));
  EXPECT_EQ(std::string(specmodel::phaseName(provider->phase)), std::string("FAILED"));
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Pending);
  EXPECT_EQ(consumer->teardownCount, 1);
  EXPECT_EQ(provider->teardownCount, 1);
  EXPECT_TRUE(throwsExpired(ctx, key));

  EXPECT_TRUE(ctx.update(provider, specmodel::MountPlan{"good-v2", false, false}));
  EXPECT_EQ(std::string(specmodel::phaseName(provider->phase)), std::string("ACTIVE"));
  EXPECT_TRUE(consumer->phase == specmodel::Phase::Active);
  EXPECT_TRUE(consumer->seen == (std::vector<std::string>{"v1", "good-v2"}));
  EXPECT_EQ(ctx.get(key), std::string("good-v2"));

  ctx.dispose();
}
