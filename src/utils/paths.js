"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AST_Convered_DIR = exports.AST_V08_DIR = exports.AST_V04_DIR = exports.AST_DIR = exports.PROJECT_ROOT = void 0;
var path_1 = require("path");

exports.PROJECT_ROOT = path_1.default.resolve(__dirname, '../..');
exports.AST_DIR = path_1.default.join(exports.PROJECT_ROOT, 'AST');
exports.AST_V04_DIR = path_1.default.join(exports.AST_DIR, '0.4');
exports.AST_V08_DIR = path_1.default.join(exports.AST_DIR, '0.8');
exports.AST_Convered_DIR = path_1.default.join(exports.AST_DIR, 'converted');
