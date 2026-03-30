import path from 'path';

export const PROJECT_ROOT = path.resolve(__dirname, '../..');
export const AST_DIR = path.join(PROJECT_ROOT, 'AST');
export const AST_V04_DIR = path.join(AST_DIR, '0.4');
export const AST_V08_DIR = path.join(AST_DIR, '0.8');
export const AST_Convered_DIR = path.join(AST_DIR, 'converted');