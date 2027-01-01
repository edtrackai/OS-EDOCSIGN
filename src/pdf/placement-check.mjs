export function boxFits(page, box) {
  return !!page && Number.isInteger(box.page) && [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 &&
    box.x + box.width <= page.widthPt + 0.01 && box.y + box.height <= page.heightPt + 0.01;
}

export function boxIssue(box, index, signer) {
  return { path: `fields.${index}`, message: `Box ${index + 1} (${signer}, ${box.type}, page ${box.page}) does not fit on its page.` };
}
