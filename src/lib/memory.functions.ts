import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";

import {
  PASSCODE_HEADER,
  adviceInputSchema,
  checkInputSchema,
  retainInputSchema,
} from "./memory-contract";
import { checkDocs, memoryStatus, remoteAdvice, retainDocs } from "./memory-service.server";

const deps = () => ({ env: process.env, passcode: getRequestHeader(PASSCODE_HEADER) ?? null });

/**
 * Reports which server settings exist. Returns names only, never values. Costs nothing.
 * POST and no-store so every check is answered by the running server, never by a cache.
 */
export const getMemoryStatus = createServerFn({ method: "POST" }).handler(async () => {
  setResponseHeader("Cache-Control", "no-store");
  return memoryStatus(process.env);
});

export const retainMemoryDocs = createServerFn({ method: "POST" })
  .inputValidator((d) => retainInputSchema.parse(d))
  .handler(async ({ data }) => retainDocs(data, deps()));

export const checkMemoryDocs = createServerFn({ method: "POST" })
  .inputValidator((d) => checkInputSchema.parse(d))
  .handler(async ({ data }) => checkDocs(data, deps()));

export const getRemoteAdvice = createServerFn({ method: "POST" })
  .inputValidator((d) => adviceInputSchema.parse(d))
  .handler(async ({ data }) => remoteAdvice(data, deps()));
