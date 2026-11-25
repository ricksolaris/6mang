// Runs in the isolated canvas browser. No user data or paid API calls are used.
async function checkPoseGallery() {
  const checks = {};
  const waitFor = async (condition) => {
    for (let index = 0; index < 150; index++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("姿态参考浏览器验收等待超时");
  };
  const open = () => { document.querySelector('.app-header [data-action="pose-gallery"]').click(); return document.querySelector(".pose-gallery-dialog"); };
  const importFile = (dialog, file) => {
    const transfer = new DataTransfer(); transfer.items.add(file);
    const input = dialog.querySelector(".pose-files"); input.files = transfer.files;
    input.dispatchEvent(new Event("change"));
  };
  const canvas = document.createElement("canvas"); canvas.width = 30; canvas.height = 40;
  canvas.getContext("2d").fillRect(0, 0, 30, 40);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const fixture = new File([blob], "pose-fixture.png", { type: "image/png" });
  const initialNodes = state.nodes.length, initialEdges = state.edges.length;
  const before = snapshot();
  let dialog = open();
  checks.poseOpensWithoutChangingGraph = dialog.open && snapshot() === before && dialog.querySelector("iframe").src === "https://ai-pose-gallery.pages.dev/";
  dialog.querySelector(".pose-close").dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
  checks.poseModalBlocksCanvasDelete = snapshot() === before;
  dialog.querySelector(".pose-close").click();
  await waitFor(() => !document.querySelector(".pose-gallery-dialog"));
  checks.poseCancelDoesNotChangeGraph = snapshot() === before;
  dialog = open();
  importFile(dialog, new File(["invalid"], "broken.png", { type: "image/png" }));
  await waitFor(() => dialog.querySelector("output").classList.contains("error"));
  checks.poseRejectsInvalidImage = dialog.querySelectorAll(".pose-picked img").length === 0 && state.nodes.length === initialNodes;
  importFile(dialog, fixture);
  await waitFor(() => !dialog.querySelector(".pose-add").disabled);
  checks.poseStagesWithoutChangingGraph = snapshot() === before && dialog.querySelectorAll(".pose-picked img").length === 1;
  dialog.querySelector(".pose-add").click();
  await waitFor(() => !document.querySelector(".pose-gallery-dialog"));
  const imported = state.nodes.find((node) => node.data.poseReference?.filename === fixture.name);
  const config = state.nodes.find((node) => node.data.label === "姿态参考生图");
  const connected = config && getImageReferenceSlots(config.id);
  checks.poseCreatesConnectedWorkflow = state.nodes.length === initialNodes + 3 && state.edges.length === initialEdges + 2 && connected.length === 1 && connected[0].node.id === imported.id;
  checks.poseUsesNormalImageProvider = config.data.model === getDefaultModel("image") && config.data.imageInputVersion === 1;
  const persisted = await canvasCasesBridge.readBlob(imported.data.url);
  const image = await canvasCasesBridge.drawable(imported.data.url);
  checks.poseAssetIsPersistedAtOriginalSize = imported.data.url.startsWith("idb-image:") && persisted.size === blob.size && image.naturalWidth === 30 && image.naturalHeight === 40;
  const withPose = snapshot();
  document.querySelector('[data-action="undo"]').click(); checks.poseUndoWholeWorkflow = state.nodes.length === initialNodes && state.edges.length === initialEdges;
  document.querySelector('[data-action="redo"]').click(); checks.poseRedoWholeWorkflow = snapshot() === withPose;
  dialog = open();
  dialog.querySelector(".pose-workflow").checked = false;
  dialog.querySelector(".pose-workflow").dispatchEvent(new Event("change"));
  const dropped = new DataTransfer(); dropped.items.add(fixture);
  const dropZone = dialog.querySelector(".pose-drop");
  dropZone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dropped }));
  dropZone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dropped }));
  await waitFor(() => !dialog.querySelector(".pose-add").disabled);
  checks.poseDropStagesWithoutChangingGraph = state.nodes.length === initialNodes + 3;
  dialog.querySelector(".pose-add").click();
  await waitFor(() => !document.querySelector(".pose-gallery-dialog"));
  checks.poseImageOnlyMode = state.nodes.length === initialNodes + 4 && state.edges.length === initialEdges + 2;
  checks.poseOriginalLink = PoseGallery.originalUrl("https://ai-pose-gallery.pages.dev/thumbs/full_std_P001_front.jpg") === "https://ai-pose-gallery.pages.dev/img/full_std_P001_front.png";
  try { PoseGallery.originalUrl("https://example.com/image.png"); checks.poseRejectsForeignLink = false; } catch { checks.poseRejectsForeignLink = true; }
  // A project switch during async persistence must never insert into another graph.
  const priorPersist = canvasCasesBridge.persist, priorDiscard = canvasCasesBridge.discard;
  const priorProject = projectLibrary.activeProjectId;
  let cleaned = false;
  canvasCasesBridge.persist = async (...args) => { const url = await priorPersist(...args); projectLibrary.activeProjectId = "switched-project"; return url; };
  canvasCasesBridge.discard = async (sources) => { await priorDiscard(sources); cleaned = true; };
  try {
    dialog = open(); importFile(dialog, fixture);
    await waitFor(() => !dialog.querySelector(".pose-add").disabled);
    const count = state.nodes.length;
    dialog.querySelector(".pose-add").click();
    await waitFor(() => dialog.querySelector("output").classList.contains("error"));
    checks.poseProjectSwitchCleansUnusedAsset = cleaned && state.nodes.length === count;
    dialog.querySelector(".pose-close").click();
    await waitFor(() => !document.querySelector(".pose-gallery-dialog"));
  } finally {
    projectLibrary.activeProjectId = priorProject;
    canvasCasesBridge.persist = priorPersist; canvasCasesBridge.discard = priorDiscard;
  }
  return checks;
}
module.exports = { checkPoseGallery };
