import type { Element, Root } from "hast";
import { visit } from "unist-util-visit";

type SizeOf = (src: string) => Promise<{ width: number; height: number } | null>;

/**
 * Give prose images their intrinsic width and height (the CSS keeps them
 * responsive with max-width/height:auto), so the browser reserves their
 * space before they load. The size lookup is injected: the site reads
 * files from public/, tests pass a stub.
 */
export default function rehypeImageSize(options: { sizeOf: SizeOf }) {
  return async (tree: Root) => {
    const jobs: Promise<void>[] = [];
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "img") return;
      const { src, width, height } = node.properties;
      if (typeof src !== "string" || width != null || height != null) return;
      jobs.push(
        options.sizeOf(src).then((size) => {
          if (!size) return;
          node.properties["width"] = size.width;
          node.properties["height"] = size.height;
        }),
      );
    });
    await Promise.all(jobs);
  };
}
