/**
 * ReservedKeywordUpgrader - rename identifiers that collide with newly reserved keywords
 * 
 * The following words became reserved in Solidity 0.5:
 * alias, apply, auto, copyof, define, immutable, implements, macro,
 * mutable, override, partial, promise, reference, sealed, sizeof,
 * supports, typedef, unchecked
 * 
 * When one of these words is used as a variable name, function name,
 * parameter name, and so on, this upgrader renames it by prefixing `_`.
 * 
 * Breaking change excerpt:
 *   New keywords are `calldata` and `constructor`.
 *   New reserved keywords are: `alias`, `apply`, `auto`, `copyof`, `define`,
 *   `immutable`, `implements`, `macro`, `mutable`, `override`, `partial`,
 *   `promise`, `reference`, `sealed`, `sizeof`, `supports`, `typedef`, `unchecked`.
 * 
 * Before:
 *   uint256 immutable = 100;
 *   function define(uint auto) public { }
 * 
 * After:
 *   uint256 _immutable = 100;
 *   function _define(uint _auto) public { }
 * 
 * Targets:
 * - VariableDeclaration (variable declarations)
 * - FunctionDefinition (function names)
 * - EventDefinition (event names)
 * - ModifierDefinition (modifier names)
 * - StructDefinition (struct names)
 * - EnumDefinition (enum names)
 * - EnumValue (enum values)
 * - Identifier (identifier references)
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    VariableDeclaration,
    EventDefinition,
    ModifierDefinition,
    StructDefinition,
    EnumDefinition,
    EnumValue,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * List of words that became reserved keywords in Solidity 0.5.
 */
const RESERVED_KEYWORDS = new Set([
    'alias',
    'apply',
    'auto',
    'calldata',
    'copyof',
    'define',
    'immutable',
    'implements',
    'macro',
    'mutable',
    'override',
    'partial',
    'promise',
    'reference',
    'sealed',
    'sizeof',
    'supports',
    'typedef',
    'unchecked'
]);

export class ReservedKeywordUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'ReservedKeywordUpgrader';
    readonly description = 'Prefix identifiers that collide with newly reserved keywords with _';

    /**
     * Map of renamed identifiers (declaration id -> new name).
     */
    private renamedIdentifiers: Map<number, string> = new Map();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        this.renamedIdentifiers.clear();
        
        // Phase 1: rename definitions (variables, functions, events, structs, enums, ...)
        this.renameDefinitions(node);
        
        // Phase 2: rename references (Identifier nodes).
        this.renameReferences(node);
    }

    /**
     * Check whether the name is reserved.
     */
    private isReservedKeyword(name: string): boolean {
        return RESERVED_KEYWORDS.has(name);
    }

    /**
     * Generate a new name by prefixing an underscore.
     */
    private generateNewName(name: string): string {
        return `_${name}`;
    }

    /**
     * Rename definition nodes.
     */
    private renameDefinitions(node: SourceUnit): void {
        // Process contracts.
        for (const contract of node.vContracts) {
            this.processContract(contract);
        }
        
        // Process top-level structs and enums as well.
        for (const child of node.children) {
            if (child instanceof StructDefinition) {
                this.processStructDefinition(child);
            } else if (child instanceof EnumDefinition) {
                this.processEnumDefinition(child);
            }
        }
    }

    /**
     * Process definitions inside a contract.
     */
    private processContract(contract: ContractDefinition): void {
        // State variables
        for (const stateVar of contract.vStateVariables) {
            this.processVariableDeclaration(stateVar);
        }
        
        // Functions
        for (const func of contract.vFunctions) {
            this.processFunctionDefinition(func);
        }
        
        // Events
        for (const event of contract.vEvents) {
            this.processEventDefinition(event);
        }
        
        // Modifiers
        for (const modifier of contract.vModifiers) {
            this.processModifierDefinition(modifier);
        }
        
        // Structs
        for (const struct of contract.vStructs) {
            this.processStructDefinition(struct);
        }
        
        // Enums
        for (const enumDef of contract.vEnums) {
            this.processEnumDefinition(enumDef);
        }
    }

    /**
     * Process a variable declaration.
     */
    private processVariableDeclaration(varDecl: VariableDeclaration): void {
        if (this.isReservedKeyword(varDecl.name)) {
            const newName = this.generateNewName(varDecl.name);
            this.renamedIdentifiers.set(varDecl.id, newName);
            varDecl.name = newName;
        }
    }

    /**
     * Process a function definition.
     */
    private processFunctionDefinition(func: FunctionDefinition): void {
        // Function name
        if (func.name && this.isReservedKeyword(func.name)) {
            const newName = this.generateNewName(func.name);
            this.renamedIdentifiers.set(func.id, newName);
            func.name = newName;
        }
        
        // Parameters
        for (const param of func.vParameters.vParameters) {
            this.processVariableDeclaration(param);
        }
        
        // Return parameters
        for (const retParam of func.vReturnParameters.vParameters) {
            this.processVariableDeclaration(retParam);
        }
        
        // Local variables inside the function body
        if (func.vBody) {
            this.processBlockForVariables(func.vBody);
        }
    }

    /**
     * Process variable declarations inside a block.
     */
    private processBlockForVariables(block: ASTNode): void {
        for (const child of block.children) {
            if (child instanceof VariableDeclaration) {
                this.processVariableDeclaration(child);
            }
            // Process nested child nodes recursively.
            if (child.children.length > 0) {
                this.processBlockForVariables(child);
            }
        }
    }

    /**
     * Process an event definition.
     */
    private processEventDefinition(event: EventDefinition): void {
        if (this.isReservedKeyword(event.name)) {
            const newName = this.generateNewName(event.name);
            this.renamedIdentifiers.set(event.id, newName);
            event.name = newName;
        }
        
        // Event parameters
        for (const param of event.vParameters.vParameters) {
            this.processVariableDeclaration(param);
        }
    }

    /**
     * Process a modifier definition.
     */
    private processModifierDefinition(modifier: ModifierDefinition): void {
        if (this.isReservedKeyword(modifier.name)) {
            const newName = this.generateNewName(modifier.name);
            this.renamedIdentifiers.set(modifier.id, newName);
            modifier.name = newName;
        }
        
        // Modifier parameters
        for (const param of modifier.vParameters.vParameters) {
            this.processVariableDeclaration(param);
        }
    }

    /**
     * Process a struct definition.
     */
    private processStructDefinition(struct: StructDefinition): void {
        if (this.isReservedKeyword(struct.name)) {
            const newName = this.generateNewName(struct.name);
            this.renamedIdentifiers.set(struct.id, newName);
            struct.name = newName;
        }
        
        // Struct members
        for (const member of struct.vMembers) {
            this.processVariableDeclaration(member);
        }
    }

    /**
     * Process an enum definition.
     */
    private processEnumDefinition(enumDef: EnumDefinition): void {
        if (this.isReservedKeyword(enumDef.name)) {
            const newName = this.generateNewName(enumDef.name);
            this.renamedIdentifiers.set(enumDef.id, newName);
            enumDef.name = newName;
        }
        
        // Enum values
        for (const value of enumDef.vMembers) {
            this.processEnumValue(value);
        }
    }

    /**
     * Process an enum value.
     */
    private processEnumValue(enumValue: EnumValue): void {
        if (this.isReservedKeyword(enumValue.name)) {
            const newName = this.generateNewName(enumValue.name);
            this.renamedIdentifiers.set(enumValue.id, newName);
            enumValue.name = newName;
        }
    }

    /**
        * Rename references (Identifier nodes).
     */
    private renameReferences(node: SourceUnit): void {
        this.walkAndRenameIdentifiers(node);
    }

    /**
     * Traverse the AST and rename Identifier nodes.
     */
    private walkAndRenameIdentifiers(node: ASTNode): void {
        if (node instanceof Identifier) {
            // If referencedDeclaration points to a renamed definition, rename the identifier.
            const refId = node.referencedDeclaration;
            if (refId !== undefined && this.renamedIdentifiers.has(refId)) {
                node.name = this.renamedIdentifiers.get(refId)!;
            } else if (this.isReservedKeyword(node.name)) {
                // If referencedDeclaration is unavailable (for example in older ASTs),
                // we could fall back to the name. However, external library references
                // should not be changed, so we conservatively leave them untouched.
            }
        }
        
        // Recurse into child nodes.
        for (const child of node.children) {
            this.walkAndRenameIdentifiers(child);
        }
    }
}

/**
 * Get the list of reserved keywords for tests.
 */
export function getReservedKeywords(): string[] {
    return Array.from(RESERVED_KEYWORDS);
}
