const Module = require("node:module");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const moduleDirectories = [
  path.join(root, "backend", "node_modules"),
  path.join(root, "frontendnext", "node_modules"),
];

process.env.NODE_PATH = [...moduleDirectories, process.env.NODE_PATH]
  .filter(Boolean)
  .join(path.delimiter);
Module._initPaths();
