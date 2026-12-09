'use strict';

const responseBodies = new WeakMap();

function readText(response) {
  if (!responseBodies.has(response)) {
    responseBodies.set(response, response.text());
  }
  return responseBodies.get(response);
}

async function readJson(response) {
  const body = await readText(response);
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new Error(`Response did not contain valid JSON (HTTP ${response.status}).`, {
      cause: error,
    });
  }
}

module.exports = { readJson, readText };
