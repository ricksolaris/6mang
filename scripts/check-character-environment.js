// Runs only in the isolated canvas browser; generation is intercepted below.
async function checkCharacterEnvironment() {
  const checks = {}, requests = [];
  const original = { hasApiKey, requestImageGeneration, recordProjectHistory };
  const canvas = document.createElement("canvas");
  canvas.width = 24; canvas.height = 32;
  const context = canvas.getContext("2d");
  context.fillStyle = "#668866"; context.fillRect(0, 0, 24, 32);
  const png = canvas.toDataURL("image/png");
  const characterUrl = await persistImageSource(png);
  context.fillStyle = "#557799"; context.fillRect(0, 0, 24, 32);
  const environmentUrl = await persistImageSource(canvas.toDataURL("image/png"));
  const character = createCanvasNode("image", { x: 0, y: 0 }, { url: characterUrl });
  const environment = createCanvasNode("image", { x: 0, y: 400 }, { url: environmentUrl });
  const config = createCanvasNode("characterEnvironmentConfig", { x: 360, y: 0 }, { environment: "", model: "nanobanana-pro" });
  const output = createCanvasNode("image", { x: 760, y: 0 });
  const waitFor = async (condition) => {
    for (let i = 0; i < 150; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("角色环境适配浏览器验收等待超时");
  };
  const nodeEl = () => world.querySelector(`[data-id="${config.id}"]`);
  const button = () => nodeEl().querySelector('[data-node-action="generate-character-environment"]');
  const hint = () => nodeEl().querySelector("[data-character-environment-hint]");
  const inputDescription = (value) => {
    const input = nodeEl().querySelector('[data-field="environment"]');
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    hasApiKey = () => true;
    requestImageGeneration = async (requestConfig, prompt, images) => {
      requests.push({ prompt, images, model: requestConfig.data.model });
      return characterUrl;
    };
    recordProjectHistory = async () => {};
    state.nodes = [character, environment, config, output];
    state.edges = []; state.groups = []; setSelectedNodes([]); render();
    addEdge(character.id, config.id);
    addEdge(environment.id, config.id);
    addEdge(config.id, output.id, "output");
    checks.characterEnvironmentReferenceEnablesButton = !button().disabled && getNode(config.id).data.environment === "";
    button().click();
    await waitFor(() => requests.length === 1 && getNode(output.id).data.loading === false);
    checks.characterEnvironmentClickGenerates = getNode(output.id).data.url === characterUrl
      && requests[0].images.length === 2 && requests[0].images[0] !== requests[0].images[1]
      && requests[0].prompt.includes("环境：以图片2中的环境为准");
    const environmentEdge = state.edges.find((edge) => edge.source === environment.id && edge.target === config.id);
    removeEdge(environmentEdge.id);
    checks.characterEnvironmentMissingInputExplained = button().disabled && hint().textContent.includes("环境参考图，或填写环境描述")
      && Number(getComputedStyle(button()).opacity) < 1;
    button().click();
    checks.characterEnvironmentDisabledClickDoesNotSubmit = requests.length === 1;
    inputDescription("雨夜街道");
    checks.characterEnvironmentTypingEnablesButton = !button().disabled && hint().className === "node-tip";
    button().click();
    await waitFor(() => requests.length === 2 && getNode(output.id).data.loading === false);
    checks.characterEnvironmentDescriptionGenerates = requests[1].images.length === 1 && requests[1].prompt.includes("环境：雨夜街道");
    inputDescription("");
    checks.characterEnvironmentClearingDisablesButton = button().disabled && hint().className === "node-inline-error";
    addEdge(environment.id, config.id);
    checks.characterEnvironmentReconnectEnablesButton = !button().disabled;
    const characterEdge = state.edges.find((edge) => edge.source === character.id && edge.target === config.id);
    // Leave the environment in slot 2 by clearing the character image in place.
    updateNode(character.id, { url: false });
    checks.characterEnvironmentMissingCharacterExplained = button().disabled && hint().textContent.includes("角色参考图") && Boolean(characterEdge);
    updateNode(character.id, { url: characterUrl });
    return checks;
  } finally {
    hasApiKey = original.hasApiKey;
    requestImageGeneration = original.requestImageGeneration;
    recordProjectHistory = original.recordProjectHistory;
  }
}
module.exports = { checkCharacterEnvironment };
