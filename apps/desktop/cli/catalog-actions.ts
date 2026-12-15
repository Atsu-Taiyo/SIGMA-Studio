import { z } from "zod";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { AgentCliError, SERVER_UNAVAILABLE, type AgentClient, type AgentIdentity } from "./agent-client";

const ORGANIZE_ACTIONS = ["rename", "move", "copy", "delete"] as const;
type OrganizeAction = (typeof ORGANIZE_ACTIONS)[number];
type CatalogRequest =
  | { action: "rename"; targetId: string; name: string }
  | { action: "move"; targetId: string; parent: string }
  | { action: "copy"; targetId: string; parent?: string; name?: string }
  | { action: "delete"; targetId: string }
  | { action: "create-workspace"; name: string; organizationId?: string };

type CatalogActionValues = {
  parent?: string;
  name?: string;
  organization?: string;
  "operation-id"?: string;
  yes?: boolean;
  "dry-run"?: boolean;
  plan?: string;
};

const idSchema = z.string().min(1).max(180);
const inputIdSchema = z.string().trim().min(1).max(180);
const catalogNameSchema = z.string().min(1).refine((value) => Array.from(value).length <= 240, {
  message: "名前は1〜240文字で指定してください。",
});
const inputNameSchema = z.string().trim().min(1).refine((value) => Array.from(value).length <= 240, {
  message: "名前は1〜240文字で指定してください。",
});
const uuidSchema = z.uuid();
const planIdSchema = z.string().min(1).max(180);

const initialScopeSchema = z.union([
  z.null(),
  z.string(),
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);
const collisionSchema = z.union([
  z.string().min(1),
  z.object({ id: idSchema.optional(), name: catalogNameSchema.optional() }),
]);
const countsSchema = z.object({
  files: z.number().int().nonnegative(),
  folders: z.number().int().nonnegative(),
});
const targetSchema = z.object({
  id: idSchema.nullable().optional(),
  targetId: idSchema.nullable().optional(),
  name: catalogNameSchema.optional(),
  parent: idSchema.nullable().optional(),
  parentId: idSchema.nullable().optional(),
});

const planSchema = z.object({
  action: z.enum(["rename", "move", "copy", "delete", "create-workspace"]),
  planId: planIdSchema,
  operationId: uuidSchema,
  ownerId: idSchema,
  initialScope: initialScopeSchema,
  organizationId: idSchema.nullable().optional(),
  target: targetSchema.nullable().optional(),
  targetId: idSchema.nullable().optional(),
  name: catalogNameSchema.optional(),
  parent: idSchema.nullable().optional(),
  parentId: idSchema.nullable().optional(),
  counts: countsSchema,
  restorable: z.boolean(),
  collisions: z.array(collisionSchema),
  scopeChanged: z.boolean(),
  allowed: z.boolean(),
  reason: z.string().nullable().optional(),
});

const planRefusalSchema = z.object({
  action: planSchema.shape.action,
  allowed: z.literal(false),
  reason: z.string().nullable().optional(),
});

const receiptSchema = z.object({
  operationId: uuidSchema,
  planId: planIdSchema,
  action: z.enum(["rename", "move", "copy", "delete", "create-workspace"]).optional(),
  targetId: idSchema.nullable().optional(),
  nodeId: idSchema.nullable().optional(),
  workspaceId: idSchema.nullable().optional(),
  ids: z.array(idSchema).optional(),
  nodeIds: z.array(idSchema).optional(),
  createdIds: z.array(idSchema).optional(),
  newIds: z.array(idSchema).optional(),
  copiedIds: z.array(idSchema).optional(),
  deletedIds: z.array(idSchema).optional(),
  fileIds: z.array(idSchema).optional(),
  folderIds: z.array(idSchema).optional(),
  counts: countsSchema.partial().optional(),
});

type ParsedPlan = z.infer<typeof planSchema>;
type ParsedReceipt = z.infer<typeof receiptSchema>;
type PlanTarget = { id: string | null | undefined; name: string | undefined; parent: string | null | undefined };

const invalid = (message: string, nextAction?: string) => new AgentCliError("INVALID_INPUT", message, nextAction);
const unsupported = () => new AgentCliError(
  "CATALOG_ACTIONS_UNSUPPORTED",
  "接続先のサーバーは共有カタログの整理にまだ対応していません。",
  "サーバーの更新を待つか、アプリの画面で同じ操作を行ってください。",
);
const planMismatch = (detail: string) => new AgentCliError(
  "CATALOG_PLAN_MISMATCH",
  `サーバーが返した計画が指定した操作と一致しません（${detail}）。`,
  "操作を繰り返さず、CLI とサーバーの版を確認してください。",
);
const receiptMismatch = (detail: string) => new AgentCliError(
  "CATALOG_RECEIPT_MISMATCH",
  `共有カタログの実行結果が指定した操作と一致しません（${detail}）。`,
  "結果を確定しないでください。同じ --plan と --operation-id で再実行し、サーバーの状態を確認してください。",
);

function assertWriteAccess(identity: Pick<AgentIdentity, "access">) {
  if (identity.access !== "write") {
    throw new AgentCliError(
      "CATALOG_ACTION_FORBIDDEN",
      "このトークンは読み取り専用で、共有カタログを整理する権限がありません。",
      "読み取りと編集ができるトークンを発行してもらってください。",
    );
  }
}

function parseInputId(value: string, label: string): string {
  const parsed = inputIdSchema.safeParse(value);
  if (!parsed.success) throw invalid(`${label} を指定してください。`);
  return parsed.data;
}

function parseInputName(value: string, label: string): string {
  const parsed = inputNameSchema.safeParse(value);
  if (!parsed.success) throw invalid(`${label}は1〜240文字で指定してください。`);
  return parsed.data;
}

function buildRequest(command: string, args: readonly string[], values: CatalogActionValues): CatalogRequest {
  if (command === "organize") {
    if (values.organization !== undefined) throw invalid("organize では --organization を指定できません。");
    if (args.length !== 2) throw invalid("organize <rename|move|copy|delete> <nodeId> の形式で指定してください。");
    const actionValue = args[0]!;
    if (!(ORGANIZE_ACTIONS as readonly string[]).includes(actionValue)) {
      throw invalid(`不明な整理操作です: ${actionValue}`, "rename / move / copy / delete のいずれかを指定してください。");
    }
    const action = actionValue as OrganizeAction;
    const targetId = parseInputId(args[1]!, "nodeId");
    const parent = values.parent === undefined ? undefined : parseInputId(values.parent, "parent");
    const name = values.name === undefined ? undefined : parseInputName(values.name, "name");

    switch (action) {
      case "rename":
        if (parent !== undefined) throw invalid("rename では --parent を指定できません。");
        if (name === undefined) throw invalid("rename には --name を指定してください。");
        return { action, targetId, name };
      case "move":
        if (name !== undefined) throw invalid("move では --name を指定できません。");
        if (parent === undefined) throw invalid("move には --parent を指定してください。");
        return { action, targetId, parent };
      case "copy":
        if (parent === undefined && name === undefined) throw invalid("copy には --parent または --name を指定してください。");
        return { action, targetId, ...(parent !== undefined ? { parent } : {}), ...(name !== undefined ? { name } : {}) };
      case "delete":
        if (parent !== undefined || name !== undefined) throw invalid("delete では --parent や --name を指定できません。");
        return { action, targetId };
      default:
        throw invalid(`不明な整理操作です: ${action}`);
    }
  }

  if (command === "create-workspace") {
    if (values.parent !== undefined) throw invalid("create-workspace では --parent を指定できません。");
    if (values.name !== undefined) throw invalid("create-workspace の名前は位置引数で指定してください。");
    if (args.length !== 1) throw invalid("create-workspace <name> [--organization <id>] の形式で指定してください。");
    const name = parseInputName(args[0]!, "ワークスペース名");
    const organizationId = values.organization === undefined ? undefined : parseInputId(values.organization, "organization");
    return { action: "create-workspace", name, ...(organizationId !== undefined ? { organizationId } : {}) };
  }

  throw invalid(`不明な共有カタログ操作です: ${command}`, "organize または create-workspace を指定してください。");
}

function isLegacyServer(error: unknown): boolean {
  if (!(error instanceof CollaborationHttpError)) return false;
  if (error.status === 405 || error.status === 501) return true;
  return error.status === 404 && ["NOT_FOUND", "HTTP_404"].includes(error.message);
}

function parseResponse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
  nextAction = "CLI とサーバーの版を確認し、同じ要求を繰り返さないでください。",
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AgentCliError(
      "INVALID_CATALOG_RESPONSE",
      `${label}の応答が共有カタログの契約と一致しません。`,
      nextAction,
    );
  }
  return parsed.data;
}

function planTarget(plan: ParsedPlan): PlanTarget {
  const target = plan.target;
  return {
    id: target?.id != null ? target.id
      : target?.targetId != null ? target.targetId
        : plan.targetId,
    name: target?.name ?? plan.name,
    parent: target?.parent !== undefined ? target.parent
      : target?.parentId !== undefined ? target.parentId
        : plan.parent !== undefined ? plan.parent
          : plan.parentId,
  };
}

const KNOWN_PLAN_REFUSALS: Record<string, { message: string; nextAction: string } | undefined> = {
  COPY_UNSUPPORTED: {
    message: "接続先の共有サーバーは、教材やフォルダーの複製にまだ対応していません（COPY_UNSUPPORTED）。共有ライブラリは変更していません。",
    nextAction: "複製はサーバーが対応するまで使えません。名前の変更・移動・削除（organize rename / move / delete）は使えます。利用者にそう伝えてください。",
  },
  ORGANIZATION_UNSUPPORTED: {
    message: "接続先の共有サーバーは、組織のワークスペースの作成にまだ対応していません（ORGANIZATION_UNSUPPORTED）。ワークスペースは作成していません。",
    nextAction: "`--organization` を付けずに実行すると、個人のワークスペースとして作れます。組織に作るかどうかを利用者に確認してください。",
  },
};

function planNotAllowedError(reason: string | null | undefined) {
  const trimmed = reason?.trim();
  const known = trimmed ? KNOWN_PLAN_REFUSALS[trimmed] : undefined;
  return new AgentCliError(
    "CATALOG_ACTION_NOT_ALLOWED",
    known ? known.message : trimmed ? `共有カタログの操作は許可されませんでした: ${trimmed}` : "共有カタログの操作は許可されませんでした。",
    known ? known.nextAction : "対象と権限を確認し、利用者に伝えてください。",
    trimmed ? { reason: trimmed } : undefined,
  );
}

function assertPlanMatches(plan: ParsedPlan, request: CatalogRequest) {
  if (plan.action !== request.action) throw planMismatch("操作の種類");
  if (!plan.allowed) throw planNotAllowedError(plan.reason);
  if (plan.collisions.length > 0) {
    const collisions = plan.collisions.map((collision) => typeof collision === "string"
      ? collision : collision.name ?? collision.id ?? "既存の項目");
    throw new AgentCliError(
      "CATALOG_COLLISION",
      `移動先または複製先に項目があります: ${collisions.join(", ")}`,
      "別の名前または移動先を指定してください。",
      { collisions: plan.collisions },
    );
  }
  if (plan.scopeChanged) {
    throw new AgentCliError(
      "CATALOG_SCOPE_CHANGED",
      "この操作ではトークンの共有範囲が変わるため中止しました。",
      "移動先とトークンの共有範囲を確認してください。",
    );
  }
  const target = planTarget(plan);
  if (request.action === "create-workspace") {
    if (target.name !== request.name) throw planMismatch("ワークスペース名");
    if ((plan.organizationId ?? null) !== (request.organizationId ?? null)) throw planMismatch("組織");
    return;
  }

  if (!target.id || target.id !== request.targetId) throw planMismatch("対象 ID");
  if (target.name === undefined) throw planMismatch("対象の名前");
  if ("name" in request && request.name !== undefined && target.name !== request.name) throw planMismatch("名前");
  if ("parent" in request && request.parent !== undefined) {
    if (target.parent === undefined || target.parent !== request.parent) throw planMismatch("移動先");
  }
}

function uniqueList(value: string[], detail: string) {
  if (new Set(value).size !== value.length) throw receiptMismatch(detail);
}

function assertReceiptMatches(receipt: ParsedReceipt, request: CatalogRequest, planId: string, operationId: string) {
  if (receipt.operationId !== operationId) throw receiptMismatch("operationId");
  if (receipt.planId !== planId) throw receiptMismatch("planId");
  if (receipt.action !== undefined && receipt.action !== request.action) throw receiptMismatch("操作の種類");

  if (request.action === "create-workspace") {
    if (!receipt.workspaceId) {
      throw new AgentCliError(
        "INVALID_CATALOG_RESPONSE",
        "ワークスペース作成の実行結果に workspaceId がありません。",
        "同じ --plan と --operation-id で再実行して結果を確認してください。",
      );
    }
    if (receipt.targetId != null && receipt.targetId !== receipt.workspaceId) throw receiptMismatch("workspaceId");
    if (receipt.nodeId != null && receipt.nodeId !== receipt.workspaceId) throw receiptMismatch("workspaceId");
    return;
  }

  if (request.action === "copy") {
    for (const list of [receipt.ids, receipt.nodeIds, receipt.createdIds, receipt.newIds, receipt.copiedIds, receipt.fileIds, receipt.folderIds]) {
      if (list) uniqueList(list, "新しい ID が重複しています");
    }
    const ids = new Set([
      ...(receipt.targetId ? [receipt.targetId] : []),
      ...(receipt.nodeId ? [receipt.nodeId] : []),
      ...(receipt.ids ?? []),
      ...(receipt.nodeIds ?? []),
      ...(receipt.createdIds ?? []),
      ...(receipt.newIds ?? []),
      ...(receipt.copiedIds ?? []),
      ...(receipt.fileIds ?? []),
      ...(receipt.folderIds ?? []),
    ]);
    if (!ids.size) {
      throw new AgentCliError(
        "INVALID_CATALOG_RESPONSE",
        "複製の実行結果に新しい ID がありません。",
        "同じ --plan と --operation-id で再実行して結果を確認してください。",
      );
    }
    if (ids.has(request.targetId)) throw receiptMismatch("複製に元の ID が使われています");
    return;
  }

  if (receipt.targetId !== undefined && receipt.targetId !== request.targetId) throw receiptMismatch("対象 ID");
  if (receipt.nodeId != null && receipt.nodeId !== request.targetId) throw receiptMismatch("対象 ID");
  for (const list of [receipt.ids, receipt.nodeIds, receipt.deletedIds]) {
    if (list) uniqueList(list, "対象の ID が重複しています");
  }
  const directTarget = receipt.targetId ?? receipt.nodeId;
  const listedTargets = [...(receipt.ids ?? []), ...(receipt.nodeIds ?? []), ...(receipt.deletedIds ?? [])];
  if (directTarget !== request.targetId && !listedTargets.includes(request.targetId)) {
    throw receiptMismatch("移動・削除した ID が元の ID と一致しません");
  }
}

async function requestPlan(client: AgentClient, request: CatalogRequest): Promise<ParsedPlan> {
  let raw: unknown;
  try {
    raw = await client.json<unknown>("/agent/catalog/plan", 64 * 1024, request);
  } catch (error) {
    if (isLegacyServer(error)) throw unsupported();
    if (error instanceof AgentCliError || error instanceof CollaborationHttpError) throw error;
    throw new AgentCliError(
      "INVALID_CATALOG_RESPONSE",
      "共有カタログの計画応答を読み取れませんでした。",
      "接続先とサーバーの版を確認してください。",
    );
  }
  const refusal = planRefusalSchema.safeParse(raw);
  if (refusal.success) {
    if (refusal.data.action !== request.action) throw planMismatch("操作の種類");
    throw planNotAllowedError(refusal.data.reason);
  }
  return parseResponse(planSchema, raw, "共有カタログの計画");
}

async function requestCommit(
  client: AgentClient,
  body: { operationId: string; planId: string; request: CatalogRequest },
): Promise<ParsedReceipt> {
  let raw: unknown;
  try {
    raw = await client.json<unknown>("/agent/catalog/commit", 64 * 1024, body);
  } catch (error) {
    if (isLegacyServer(error)) throw unsupported();
    if (error instanceof AgentCliError && error.code !== SERVER_UNAVAILABLE) throw error;
    if (error instanceof CollaborationHttpError) throw error;
    throw new AgentCliError(
      "CATALOG_COMMIT_UNCONFIRMED",
      "共有カタログへの操作結果を確認できませんでした。",
      "同じ --plan と --operation-id で再実行し、結果を確認してください。",
    );
  }
  return parseResponse(
    receiptSchema,
    raw,
    "共有カタログの実行結果",
    "同じ --plan と --operation-id で再実行して結果を確認してください。",
  );
}

/**
 * Runs one shared-catalog action. Preview is the default; confirmation requires the reviewed plan ID
 * and operation ID, and `--dry-run` never commits. Server responses are validated before returning.
 */
export async function runCatalogAction(
  client: AgentClient,
  identity: AgentIdentity,
  command: string,
  args: string[],
  values: CatalogActionValues,
): Promise<Record<string, unknown>> {
  assertWriteAccess(identity);
  const options = values;
  const request = buildRequest(command, args, options);
  const apply = options.yes === true && options["dry-run"] !== true;

  if (!apply) {
    const plan = await requestPlan(client, request);
    assertPlanMatches(plan, request);
    return { ...plan, dryRun: true, applied: false };
  }

  const planIdResult = planIdSchema.safeParse(options.plan);
  if (!planIdResult.success) {
    throw invalid("--yes で実行するには --plan <planId> を指定してください。",
      "先に --yes を付けずに実行して計画を確認し、表示された planId を指定してください。");
  }
  const operationIdResult = uuidSchema.safeParse(options["operation-id"]);
  if (!operationIdResult.success) {
    throw invalid("--yes で実行するには --operation-id <uuid> を指定してください。",
      "計画に表示された operationId を --operation-id に指定してください。");
  }

  const planId = planIdResult.data;
  const operationId = operationIdResult.data;
  const current = await client.whoami();
  assertWriteAccess(current);
  const receipt = await requestCommit(client, { operationId, planId, request });
  assertReceiptMatches(receipt, request, planId, operationId);
  return { ...receipt, dryRun: false, applied: true };
}
