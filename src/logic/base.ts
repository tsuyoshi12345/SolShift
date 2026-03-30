/**
 * Base class and type definitions for AST upgraders
 */
import {
    ASTNode,
    ASTContext,
    ASTNodePostprocessor
} from 'solc-typed-ast';

/**
 * Array type for postprocessors
 * Allows multiple postprocessors to be passed in externally
 */
export type PostprocessorList = ASTNodePostprocessor<any>[];

/**
 * Base class for AST upgraders
 * Inherit from this class when creating a new upgrader
 */
export abstract class BaseASTUpgrader<T extends ASTNode> implements ASTNodePostprocessor<T> {
    /** Upgrader name for debugging/logging */
    abstract readonly name: string;
    
    /** Upgrader description */
    abstract readonly description: string;

    /** Determines whether this node is supported */
    abstract isSupportedNode(node: ASTNode): node is T;

    /** Processes the node and applies transformations */
    abstract process(node: T, context: ASTContext): void;
}
