import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from "@aws-sdk/lib-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { vi } from "vitest";

/**
 * An in-memory stand-in for DynamoDB behind the document client, for tests.
 * It stores items as DynamoDB would (marshalled and back, with the client's
 * default options) and enforces the request rules a plain mock lets through:
 * no filter on a key attribute, every expression name and value defined and
 * used, at most 100 operations per transaction and one per item, items under
 * 400 KB. It evaluates the condition and update expressions this API uses,
 * and throws on any other form rather than guessing.
 */

type Item = Record<string, unknown>;
type Names = Record<string, string> | undefined;
type Values = Record<string, unknown> | undefined;

const MAX_ITEM_BYTES = 400 * 1024;
const MAX_TRANSACTION_OPS = 100;

export class DynamoRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationException";
  }
}

function cancelled(reasons: { Code: string }[]) {
  return Object.assign(new Error("Transaction cancelled"), {
    name: "TransactionCanceledException",
    CancellationReasons: reasons,
  });
}

/** Checks that every #name and :value is defined and used, as DynamoDB does. */
function checkExpressions(
  expressions: (string | undefined)[],
  names: Names,
  values: Values,
) {
  const text = expressions.filter(Boolean).join(" ");
  const usedNames = new Set(text.match(/#[A-Za-z0-9_]+/g) ?? []);
  const usedValues = new Set(text.match(/:[A-Za-z0-9_]+/g) ?? []);
  for (const n of usedNames) {
    if (!names?.[n]) throw new DynamoRuleError(`Name ${n} is not defined`);
  }
  for (const v of usedValues) {
    if (!values || !(v in values)) {
      throw new DynamoRuleError(`Value ${v} is not defined`);
    }
  }
  for (const n of Object.keys(names ?? {})) {
    if (!usedNames.has(n)) throw new DynamoRuleError(`Name ${n} is unused`);
  }
  for (const v of Object.keys(values ?? {})) {
    if (!usedValues.has(v)) throw new DynamoRuleError(`Value ${v} is unused`);
  }
}

/** The attribute names a path refers to, after #name substitution. */
const resolve = (path: string, names: Names) =>
  path.split(".").map((p) => (p.startsWith("#") ? names![p]! : p));

function get(item: Item | undefined, path: string, names: Names): unknown {
  let at: unknown = item;
  for (const key of resolve(path, names)) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Item)[key];
  }
  return at;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Evaluates the condition forms this API uses: terms joined by AND or OR. */
function holds(
  expression: string | undefined,
  item: Item | undefined,
  names: Names,
  values: Values,
): boolean {
  if (!expression) return true;
  const term = (t: string): boolean => {
    let m = /^attribute_exists\(([#\w.]+)\)$/.exec(t);
    if (m) return get(item, m[1]!, names) !== undefined;
    m = /^attribute_not_exists\(([#\w.]+)\)$/.exec(t);
    if (m) return get(item, m[1]!, names) === undefined;
    m = /^([#\w.]+) (=|<|<=) (:\w+)$/.exec(t);
    if (m) {
      const left = get(item, m[1]!, names);
      const right = values![m[3]!];
      if (m[2] === "=") return same(left, right);
      if (typeof left !== "number" || typeof right !== "number") return false;
      return m[2] === "<" ? left < right : left <= right;
    }
    throw new Error(`fakeDynamo: unsupported condition "${t}"`);
  };
  if (expression.includes(" OR ") && expression.includes(" AND ")) {
    throw new Error(`fakeDynamo: mixed AND/OR in "${expression}"`);
  }
  if (expression.includes(" OR ")) {
    return expression.split(" OR ").some((t) => term(t.trim()));
  }
  return expression.split(" AND ").every((t) => term(t.trim()));
}

/** Applies the update forms this API uses: SET a = :v, ADD a :n. */
function update(
  item: Item,
  expression: string,
  names: Names,
  values: Values,
): Item {
  const next = structuredClone(item);
  const clauses = expression.split(/(?=\b(?:SET|ADD)\b)/);
  for (const clause of clauses) {
    const [verb, ...rest] = clause.trim().split(" ");
    const body = rest.join(" ");
    for (const part of body.split(",").map((p) => p.trim())) {
      if (verb === "SET") {
        const [path, value] = part.split(" = ") as [string, string];
        const keys = resolve(path, names);
        if (keys.length !== 1)
          throw new Error(`fakeDynamo: nested SET ${path}`);
        next[keys[0]!] = values![value];
      } else if (verb === "ADD") {
        const [path, value] = part.split(" ") as [string, string];
        const key = resolve(path, names)[0]!;
        next[key] = ((next[key] as number) ?? 0) + (values![value] as number);
      } else throw new Error(`fakeDynamo: unsupported update "${clause}"`);
    }
  }
  return next;
}

export interface FakeDynamo {
  client: DynamoDBDocumentClient;
  /** Every item stored, keyed "PK|SK". */
  items: Map<string, Item>;
  /** Every request the client sent, in order. */
  requests: unknown[];
}

/** Wires the fake into a document client by replacing its send(). */
export function fakeDynamo(client: DynamoDBDocumentClient): FakeDynamo {
  const items = new Map<string, Item>();
  const requests: unknown[] = [];
  const key = (k: { PK?: unknown; SK?: unknown }) => `${k.PK}|${k.SK}`;
  // As DynamoDB stores it: the client's default marshalling, then back.
  const stored = (item: Item) => {
    const marshalled = marshall(item);
    if (JSON.stringify(marshalled).length > MAX_ITEM_BYTES) {
      throw new DynamoRuleError(`Item ${key(item)} is over 400 KB`);
    }
    return unmarshall(marshalled) as Item;
  };

  vi.spyOn(client, "send").mockImplementation((async (command: unknown) => {
    requests.push(command);
    if (command instanceof GetCommand) {
      const input = command.input;
      const item = items.get(key(input.Key!));
      return { Item: item ? structuredClone(item) : undefined, $metadata: {} };
    }
    if (command instanceof QueryCommand) {
      const input = command.input;
      checkExpressions(
        [input.KeyConditionExpression, input.FilterExpression],
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues,
      );
      if (input.FilterExpression) {
        const filtered = input.FilterExpression.match(/#?\w+/g) ?? [];
        for (const word of filtered) {
          const attr = word.startsWith("#")
            ? input.ExpressionAttributeNames?.[word]
            : word;
          if (attr === "PK" || attr === "SK") {
            throw new DynamoRuleError(
              `Filter Expression can only contain non-primary key attributes: Primary key attribute: ${attr}`,
            );
          }
        }
      }
      const m = /^PK = (:\w+)$/.exec(input.KeyConditionExpression ?? "");
      if (!m)
        throw new Error("fakeDynamo: only PK = :pk queries are supported");
      const pk = input.ExpressionAttributeValues![m[1]!];
      const found = [...items.values()]
        .filter((i) => i.PK === pk)
        .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
      return { Items: structuredClone(found), $metadata: {} };
    }
    if (command instanceof TransactWriteCommand) {
      const ops = command.input.TransactItems ?? [];
      if (ops.length > MAX_TRANSACTION_OPS) {
        throw new DynamoRuleError(
          `${ops.length} operations in one transaction`,
        );
      }
      const touched = new Set<string>();
      const plan: (() => void)[] = [];
      const reasons: { Code: string }[] = [];
      for (const op of ops) {
        const one = (op.Put ?? op.Update ?? op.Delete ?? op.ConditionCheck)!;
        const k = key(op.Put ? op.Put.Item! : (one as { Key: Item }).Key);
        if (touched.has(k)) {
          throw new DynamoRuleError(
            `Transaction request cannot include multiple operations on one item: ${k}`,
          );
        }
        touched.add(k);
        checkExpressions(
          [one.ConditionExpression, op.Update?.UpdateExpression],
          one.ExpressionAttributeNames,
          one.ExpressionAttributeValues,
        );
        const current = items.get(k);
        const ok = holds(
          one.ConditionExpression,
          current,
          one.ExpressionAttributeNames,
          one.ExpressionAttributeValues,
        );
        reasons.push({ Code: ok ? "None" : "ConditionalCheckFailed" });
        if (op.Put) {
          const item = stored(op.Put.Item!);
          plan.push(() => items.set(k, item));
        } else if (op.Update) {
          const base = current ?? { ...op.Update.Key };
          const item = stored(
            update(
              base,
              op.Update.UpdateExpression!,
              op.Update.ExpressionAttributeNames,
              op.Update.ExpressionAttributeValues,
            ),
          );
          plan.push(() => items.set(k, item));
        } else if (op.Delete) {
          plan.push(() => items.delete(k));
        }
      }
      if (reasons.some((r) => r.Code !== "None")) throw cancelled(reasons);
      for (const apply of plan) apply();
      return { $metadata: {} };
    }
    throw new Error(
      `fakeDynamo: unsupported command ${(command as object).constructor.name}`,
    );
  }) as never);

  return { client, items, requests };
}
