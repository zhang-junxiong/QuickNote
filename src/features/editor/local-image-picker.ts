import { ref } from "vue";
import { normalizeApiError } from "@/services/ipc";
import { useToastStore } from "@/stores/toast";
import type { AssetInfo } from "@/types/api";
import type { DeferredInsertion } from "./editor-adapter";

type ImagePickAction = "import" | "commit" | "discard";

interface LocalImagePickScope {
  insertion: DeferredInsertion | null;
  current(): boolean;
  pick(): Promise<string | null>;
  finish(
    ticket: string,
    action: ImagePickAction,
  ): Promise<readonly Pick<AssetInfo, "relativePath">[]>;
  relativePath?(assetPath: string): string;
}

/** Keep native copies associated with the original editor selection until the edit commits. */
export function useLocalImagePicker<Request = undefined>(options: {
  capture(request?: Request): LocalImagePickScope | null;
}) {
  const toast = useToastStore();
  const pickingImage = ref(false);

  async function insertLocalImages(request?: Request) {
    if (pickingImage.value) return;
    const scope = options.capture(request);
    if (!scope) return;
    const { insertion } = scope;
    if (!insertion) {
      toast.info("请完成当前输入，再将光标放在笔记正文中");
      return;
    }
    const current = () => scope.current() && insertion.current();
    pickingImage.value = true;
    let ticket: string | null = null;
    let inserted = false;
    try {
      ticket = await scope.pick();
      if (!ticket) return;
      if (!current()) {
        toast.info("笔记或光标已变化，请重新选择图片");
        return;
      }
      const selected = await scope.finish(ticket, "import");
      if (!selected.length) return;
      const links = selected.map(({ relativePath }) => {
        const target = (scope.relativePath?.(relativePath) ?? relativePath)
          .split("/")
          .map((part) => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29"))
          .join("/");
        return `![](${target})`;
      });
      if (current()) {
        // A dispatch that throws may already have changed the document. Keep its attachments.
        inserted = true;
        inserted = insertion.insert("\n" + links.join("\n\n") + "\n");
      }
      if (!inserted) toast.info("笔记或光标已变化，请重新选择图片");
    } catch (error) {
      toast.error(`插入图片失败：${normalizeApiError(error).message}`);
    } finally {
      if (ticket) {
        try {
          await scope.finish(ticket, inserted ? "commit" : "discard");
        } catch (error) {
          if (!inserted) {
            toast.error(`未能安全清理已复制的图片：${normalizeApiError(error).message}`);
          }
        }
      }
      pickingImage.value = false;
    }
  }

  return { insertLocalImages, pickingImage };
}
