// Detox expects a Node stream from the old JsonlParser.make API.
exports.make = require('stream-json-runtime/jsonl/parser.js').parser.asStream;
