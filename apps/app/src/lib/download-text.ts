/** Save text the page already holds as a file. */
export const downloadText = (fileName: string, contents: string, contentType: string) => {
  const href = URL.createObjectURL(new Blob([contents], { type: `${contentType};charset=utf-8` }));
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(href);
};
