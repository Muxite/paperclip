import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addIssueCommentSchema, updateIssueSchema } from "./issue.js";

// automax patch: a reply may carry up to 100 attachments (upstream allowed 20).
const ids = (n: number) => Array.from({ length: n }, () => randomUUID());

describe("comment attachment cap", () => {
  it("accepts 24 screenshots on a reply", () => {
    expect(updateIssueSchema.safeParse({ comment: "post game", attachmentIds: ids(24) }).success).toBe(true);
    expect(addIssueCommentSchema.safeParse({ body: "post game", attachmentIds: ids(24) }).success).toBe(true);
  });
  it("still rejects more than 100", () => {
    expect(updateIssueSchema.safeParse({ comment: "x", attachmentIds: ids(101) }).success).toBe(false);
  });
});
