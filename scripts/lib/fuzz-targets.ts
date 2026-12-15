/**
 * 模糊目标适配层：把四个生产解码目标统一成纯函数形态并分类结果。
 * 本模块只适配与分类，不修复生产代码；未声明异常如实标记为 undeclared-error。
 *
 * 目标与选择说明：
 * - JSON 帧：decodeRpcFrame，实际位于 packages/agent/src/cli/modes.ts。
 *   任务书所写 @zeta-agent/agent 入口在 scripts 根下无法解析（工作区链接位于
 *   各包 node_modules 内，scripts 根 node_modules 无该链接），故与既有
 *   scripts/build-local.ts 引用 packages 源码的先例一致，走相对源码路径导入。
 * - 清单解码：parseSbomFromLockfile，位于同目录 quality-gates.ts。
 * - 值解码：主选 resolveAssemblyProfile（packages/agent/src/assembly/builtins.ts），
 *   五档合法值加空串回退与未知值拒绝，纯字符串入参无需额外上下文；不选 deploy 侧解码。
 * - SSE 分块：readSsePayloads（packages/agent/src/providers/sse-frames.ts），
 *   该文件无包子路径导出，只能相对源码导入；适配层用真实 ReadableStream 喂入字节。
 *
 * 分类依据来自先行探针的实际抛出（不是猜测的错误类）：
 * - decodeRpcFrame：JSON.parse 的 SyntaxError 归 RPC_JSON_PARSE，
 *   非对象帧的 Error(RPC_INVALID_FRAME) 归 RPC_INVALID_FRAME。
 * - parseSbomFromLockfile：消息前缀 SBOM_PARSE / SBOM_SHAPE / SBOM_SPEC_INVALID /
 *   SBOM_INTEGRITY_MISSING / SBOM_VERSION_INVALID 分别归类。
 * - resolveAssemblyProfile：消息前缀 INVALID_PROFILE: 归类。
 * - readSsePayloads：探针下从不抛错（畸形输入只是产出更少或空载荷）；
 *   适配层构造的真实流若抛错一律记为未声明异常，因为没有探明的声明错误类型。
 */
import { decodeRpcFrame } from "../../packages/agent/src/cli/modes.ts";
import { parseSbomFromLockfile } from "./quality-gates.ts";
import { resolveAssemblyProfile } from "../../packages/agent/src/assembly/builtins.ts";
import { readSsePayloads } from "../../packages/agent/src/providers/sse-frames.ts";

type FuzzTarget = "rpcFrame" | "sbomLockfile" | "assemblyProfile" | "ssePayloads";

type FuzzOutcome<T> =
  | { readonly status: "success"; readonly target: FuzzTarget; readonly value: T }
  | {
      readonly status: "declared-error";
      readonly target: FuzzTarget;
      readonly category: string;
      readonly errorName: string;
      readonly message: string;
    }
  | {
      readonly status: "undeclared-error";
      readonly target: FuzzTarget;
      readonly category: "UNDECLARED";
      readonly errorName: string;
      readonly message: string;
    };

function describeError(error: unknown): { readonly errorName: string; readonly message: string } {
  if (error instanceof Error) return { errorName: error.name, message: error.message };
  return { errorName: "NonErrorThrow", message: String(error) };
}

function declaredError<T>(target: FuzzTarget, category: string, error: unknown): FuzzOutcome<T> {
  const described = describeError(error);
  return {
    status: "declared-error",
    target,
    category,
    errorName: described.errorName,
    message: described.message,
  };
}

function undeclaredError<T>(target: FuzzTarget, error: unknown): FuzzOutcome<T> {
  const described = describeError(error);
  return {
    status: "undeclared-error",
    target,
    category: "UNDECLARED",
    errorName: described.errorName,
    message: described.message,
  };
}

export function runRpcFrame(input: string): FuzzOutcome<Record<string, unknown>> {
  try {
    return { status: "success", target: "rpcFrame", value: decodeRpcFrame(input) };
  } catch (error) {
    const described = describeError(error);
    if (described.errorName === "SyntaxError") {
      return declaredError("rpcFrame", "RPC_JSON_PARSE", error);
    }
    if (described.message === "RPC_INVALID_FRAME") {
      return declaredError("rpcFrame", "RPC_INVALID_FRAME", error);
    }
    return undeclaredError("rpcFrame", error);
  }
}

export function runSbomLockfile(
  input: string,
): FuzzOutcome<ReturnType<typeof parseSbomFromLockfile>> {
  try {
    return { status: "success", target: "sbomLockfile", value: parseSbomFromLockfile(input) };
  } catch (error) {
    const described = describeError(error);
    const match = /^(SBOM_[A-Z_]+):/.exec(described.message);
    if (match?.[1] !== undefined) {
      return declaredError("sbomLockfile", match[1], error);
    }
    return undeclaredError("sbomLockfile", error);
  }
}

export function runAssemblyProfile(input: string): FuzzOutcome<string> {
  try {
    return { status: "success", target: "assemblyProfile", value: resolveAssemblyProfile(input) };
  } catch (error) {
    const described = describeError(error);
    if (described.message.startsWith("INVALID_PROFILE:")) {
      return declaredError("assemblyProfile", "INVALID_PROFILE", error);
    }
    return undeclaredError("assemblyProfile", error);
  }
}

export async function runSsePayloads(
  input: string,
  chunkBytes = 0,
): Promise<FuzzOutcome<readonly string[]>> {
  try {
    const bytes = new TextEncoder().encode(input);
    const chunks: Uint8Array[] = [];
    if (chunkBytes > 0) {
      for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
        chunks.push(bytes.slice(offset, offset + chunkBytes));
      }
    } else {
      chunks.push(bytes);
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const payloads: string[] = [];
    for await (const payload of readSsePayloads(body)) payloads.push(payload);
    return { status: "success", target: "ssePayloads", value: payloads };
  } catch (error) {
    return undeclaredError("ssePayloads", error);
  }
}
