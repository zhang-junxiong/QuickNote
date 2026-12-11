export type ReferenceDocument = {
  key: string;
  title: string;
  markdown: string;
  notePath: string;
  includeHeadingNumbers?: boolean;
  readImage?: (href: string) => Promise<string | null>;
};

const maxImageReads = 64;

/** Return only document content. The pane owns all interaction and styling. */
export async function renderReferenceDocument({
  markdown,
  notePath,
  includeHeadingNumbers,
  readImage,
}: ReferenceDocument): Promise<string> {
  const { renderDocumentBody } = await import("@/features/export/document-export");
  let imageReads = 0;
  return renderDocumentBody({
    format: "reference",
    markdown,
    notePath,
    includeHeadingNumbers,
    readImage: readImage
      ? async (href) => (imageReads++ < maxImageReads ? readImage(href) : null)
      : undefined,
  });
}
