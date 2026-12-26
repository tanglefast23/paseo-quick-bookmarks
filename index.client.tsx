import type { PluginClientContext } from "@getpaseo/plugin/client";
import { installQuickBookmarks } from "./client/web";

export default function contribute(client: PluginClientContext) {
  const removeBookmarks = installQuickBookmarks(client);
  return () => {
    removeBookmarks();
  };
}
