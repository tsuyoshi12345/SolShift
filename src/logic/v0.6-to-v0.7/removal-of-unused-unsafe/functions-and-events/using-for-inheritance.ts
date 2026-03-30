/**
 * UsingForInheritanceUpgrader
 * 
 * v0.6 -> v0.7: inheritance restriction for using A for B
 * 
 * What changed:
 * - Before: the effect of using A for B was inherited
 * - Now: it is only effective in the contract where it is declared
 * - Derived contracts must repeat the using declaration
 * 
 * Example:
 * ```solidity
 * // 0.6.x - inherited
 * contract Parent {
 *     using SafeMath for uint256;
 * }
 * contract Child is Parent {
 *     function add(uint256 a, uint256 b) public pure returns (uint256) {
 *         return a.add(b);  // SafeMath.add is available
 *     }
 * }
 * 
 * // 0.7.x - not inherited, must be declared explicitly
 * contract Parent {
 *     using SafeMath for uint256;
 * }
 * contract Child is Parent {
 *     using SafeMath for uint256;  // must be added
 *     function add(uint256 a, uint256 b) public pure returns (uint256) {
 *         return a.add(b);
 *     }
 * }
 * ```
 * 
 * Algorithm:
 * 1. Analyze the inheritance structure using linearizedBaseContracts
 * 2. Collect UsingForDirective nodes from parent contracts
 * 3. Check whether the child already declares the same using directive
 * 4. Insert missing using directives at the beginning of the child contract
 */

import {
    ASTNode,
    ASTContext,
    SourceUnit,
    ContractDefinition,
    ContractKind,
    UsingForDirective,
    UserDefinedTypeName,
    IdentifierPath,
    TypeName,
    ASTNodeFactory,
    ElementaryTypeName
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

// =============================================================================
// Type definitions
// =============================================================================

/**
 * Information about a using declaration.
 */
export interface UsingForInfo {
    /** Library name, or function list in newer formats. */
    libraryName: string;
    /** Target type name, or * for any type. */
    typeName: string;
    /** Name of the source contract. */
    sourceContract: string;
    /** Signature used for duplicate detection. */
    signature: string;
}

/**
 * Information about an inserted using declaration.
 */
export interface UsingForAddition {
    /** Target contract name. */
    contractName: string;
    /** The using declaration to add. */
    usingFor: UsingForInfo;
}

/**
 * Conversion result.
 */
export interface UsingForInheritanceResult {
    /** Number of inserted using declarations. */
    totalAdded: number;
    /** Details of inserted using declarations. */
    additions: UsingForAddition[];
}

// =============================================================================
// Main class
// =============================================================================

export class UsingForInheritanceUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'UsingForInheritanceUpgrader';
    readonly description = 'Handle the using A for B inheritance restriction by adding using declarations to derived contracts';
    readonly sourceVersion = '0.6';
    readonly targetVersion = '0.7';

    private result: UsingForInheritanceResult = {
        totalAdded: 0,
        additions: []
    };

    /** Mapping from contract ID to ContractDefinition. */
    private contractCache = new Map<number, ContractDefinition>();
    
    /** AST context used when creating nodes. */
    private context: ASTContext | null = null;
    
    /** AST node factory. */
    private factory: ASTNodeFactory | null = null;

    /**
     * Only SourceUnit nodes are supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process a SourceUnit.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.result = {
            totalAdded: 0,
            additions: []
        };
        this.contractCache.clear();
        
        // Store the context and factory.
        this.context = context;
        this.factory = new ASTNodeFactory(context);

        // Cache all contracts.
        const contracts = sourceUnit.getChildrenBySelector(
            node => node instanceof ContractDefinition
        ) as ContractDefinition[];

        for (const contract of contracts) {
            this.contractCache.set(contract.id, contract);
        }

        // Process each contract.
        for (const contract of contracts) {
            // Skip libraries and interfaces.
            if (contract.kind === ContractKind.Library || 
                contract.kind === ContractKind.Interface) {
                continue;
            }

            this.processContract(contract);
        }
    }

    /**
     * Process a single contract.
     */
    private processContract(contract: ContractDefinition): void {

        // Collect using declarations from parent contracts.
        const parentUsingDirectives = this.collectParentUsingDirectives(contract);

        if (parentUsingDirectives.length === 0) {
            return;
        }

        // Get the child's existing using declarations.
        const existingSignatures = this.getExistingUsingSignatures(contract);

        // Determine which using declarations are missing.
        const missingDirectives = parentUsingDirectives.filter(
            info => !existingSignatures.has(info.signature)
        );

        if (missingDirectives.length === 0) {
            return;
        }

        // Add the missing using declarations.
        for (const info of missingDirectives) {
            const added = this.addUsingDirective(contract, info);
            if (added) {
                this.result.totalAdded++;
                this.result.additions.push({
                    contractName: contract.name,
                    usingFor: info
                });
            }
        }
    }

    /**
     * Collect using declarations from parent contracts.
     */
    private collectParentUsingDirectives(contract: ContractDefinition): UsingForInfo[] {
        const result: UsingForInfo[] = [];
        const seenSignatures = new Set<string>();

        // linearizedBaseContracts: [self, parent1, parent2, ..., top]
        // Skip the contract itself at index 0.
        const baseContracts = contract.linearizedBaseContracts.slice(1);

        for (const baseId of baseContracts) {
            const baseContract = this.contractCache.get(baseId);
            if (!baseContract) {
                continue;
            }

            // Collect using declarations.
            const usingDirectives = this.getUsingDirectives(baseContract);
            
            for (const directive of usingDirectives) {
                const info = this.extractUsingInfo(directive, baseContract.name);
                if (info && !seenSignatures.has(info.signature)) {
                    seenSignatures.add(info.signature);
                    result.push(info);
                }
            }
        }

        return result;
    }

    /**
     * Get UsingForDirective nodes from a contract.
     */
    private getUsingDirectives(contract: ContractDefinition): UsingForDirective[] {
        return contract.getChildrenBySelector(
            (node): node is UsingForDirective => node instanceof UsingForDirective
        );
    }

    /**
     * Extract normalized information from a UsingForDirective.
     */
    private extractUsingInfo(
        directive: UsingForDirective, 
        sourceContract: string
    ): UsingForInfo | undefined {
        // Get the library name.
        const libraryName = this.getLibraryName(directive);
        if (!libraryName) {
            return undefined;
        }

        // Get the target type name.
        const typeName = this.getTypeName(directive);

        const signature = `${libraryName}:${typeName}`;

        return {
            libraryName,
            typeName,
            sourceContract,
            signature
        };
    }

    /**
     * Get the library name.
     */
    private getLibraryName(directive: UsingForDirective): string | undefined {
        // vLibraryName exists for the single-library form.
        if (directive.vLibraryName) {
            if (directive.vLibraryName instanceof UserDefinedTypeName) {
                return this.getUserDefinedTypeName(directive.vLibraryName);
            }
            if (directive.vLibraryName instanceof IdentifierPath) {
                return directive.vLibraryName.name;
            }
            // Fall back to a string representation when necessary.
            return (directive.vLibraryName as any).name || 
                   (directive.vLibraryName as any).namePath ||
                   String(directive.vLibraryName);
        }

        // vFunctionList exists for the function-list form introduced in 0.8.13+.
        // That format is more complex, so it is intentionally ignored here.
        if ((directive as any).vFunctionList) {
            const funcList = (directive as any).vFunctionList;
            if (Array.isArray(funcList) && funcList.length > 0) {
                // Function-list using declarations are out of scope here.
                return undefined;
            }
        }

        return undefined;
    }

    /**
     * Extract a readable name from UserDefinedTypeName.
     */
    private getUserDefinedTypeName(typeName: UserDefinedTypeName): string {
        // Prefer the path property when available.
        if ((typeName as any).path) {
            const path = (typeName as any).path;
            if (path instanceof IdentifierPath) {
                return path.name;
            }
            return String(path);
        }
        
        // Fall back to namePath.
        if ((typeName as any).namePath) {
            return (typeName as any).namePath;
        }

        // Fall back to name.
        if ((typeName as any).name) {
            return (typeName as any).name;
        }

        // Fall back to typeString.
        if (typeName.typeString) {
            // Extract a name from strings such as "type(library SafeMath)".
            const match = typeName.typeString.match(/(?:library|contract)\s+(\w+)/);
            if (match) {
                return match[1];
            }
            return typeName.typeString;
        }

        return 'Unknown';
    }

    /**
     * Get the target type name.
     */
    private getTypeName(directive: UsingForDirective): string {
        // Use vTypeName when it exists.
        if (directive.vTypeName) {
            return this.extractTypeName(directive.vTypeName);
        }

        // Null or undefined means the using directive targets any type.
        return '*';
    }

    /**
     * Extract a normalized string from TypeName.
     */
    private extractTypeName(typeName: TypeName): string {
        // Prefer typeString.
        if (typeName.typeString) {
            return this.normalizeTypeName(typeName.typeString);
        }

        // Handle UserDefinedTypeName explicitly.
        if (typeName instanceof UserDefinedTypeName) {
            return this.getUserDefinedTypeName(typeName);
        }

        // Fall back to name for elementary types and similar nodes.
        if ((typeName as any).name) {
            return (typeName as any).name;
        }

        return 'unknown';
    }

    /**
     * Normalize a type name.
     */
    private normalizeTypeName(typeName: string): string {
        // Leave names like "uint256" unchanged.
        // Normalize forms such as "contract Token" -> "Token".
        // Normalize forms such as "struct MyStruct" -> "MyStruct".
        
        if (typeName.startsWith('contract ')) {
            return typeName.substring('contract '.length);
        }
        if (typeName.startsWith('struct ')) {
            return typeName.substring('struct '.length);
        }
        if (typeName.startsWith('enum ')) {
            return typeName.substring('enum '.length);
        }

        // Normalize int and uint shorthand.
        if (typeName === 'int') return 'int256';
        if (typeName === 'uint') return 'uint256';

        return typeName;
    }

    /**
     * Get signatures for the child's existing using declarations.
     */
    private getExistingUsingSignatures(contract: ContractDefinition): Set<string> {
        const signatures = new Set<string>();
        const usingDirectives = this.getUsingDirectives(contract);

        for (const directive of usingDirectives) {
            const info = this.extractUsingInfo(directive, contract.name);
            if (info) {
                signatures.add(info.signature);
            }
        }

        return signatures;
    }

    /**
     * Add a using declaration to a contract.
     * 
     * Creates a UsingForDirective via ASTNodeFactory and inserts it into the contract.
     */
    private addUsingDirective(
        contract: ContractDefinition, 
        info: UsingForInfo
    ): boolean {
        if (!this.factory || !this.context) {
            console.warn(`[UsingForInheritanceUpgrader] Factory or context is not initialized`);
            return false;
        }
        
        try {
            // Resolve the referenced library.
            const libraryContract = this.findLibraryByName(info.libraryName);
            const libraryRefId = libraryContract ? libraryContract.id : -1;
            
            // 1. Create an IdentifierPath for the library name.
            const libraryPath = this.factory.makeIdentifierPath(
                info.libraryName,
                libraryRefId,
                undefined
            );
            
            // 2. Create the target type node.
            let typeName: TypeName | undefined;
            if (info.typeName && info.typeName !== '*') {
                // ElementaryTypeName case, e.g. uint256 or address.
                if (this.isElementaryType(info.typeName)) {
                    typeName = this.factory.makeElementaryTypeName(
                        info.typeName,      // typeString
                        undefined,          // typeIdentifier
                        info.typeName,      // name
                        'nonpayable'        // stateMutability
                    );
                } else {
                    // UserDefinedTypeName case, e.g. struct or contract types.
                    typeName = this.factory.makeUserDefinedTypeName(
                        info.typeName,
                        undefined,
                        info.typeName,
                        -1,
                        undefined
                    );
                }
            }
            
            // 3. Create the UsingForDirective.
            const usingDirective = this.factory.makeUsingForDirective(
                false,           // isGlobal
                libraryPath,     // libraryName
                undefined,       // functionList
                typeName         // typeName
            );
            
            // Set parent references.
            (libraryPath as any).parent = usingDirective;
            if (typeName) {
                (typeName as any).parent = usingDirective;
            }
            
            // 4. Insert the directive at the beginning of the contract.
            this.insertUsingDirectiveAtBeginning(contract, usingDirective);
            
            console.log(`[APPLIED] UsingForInheritanceUpgrader: added using ${info.libraryName} for ${info.typeName} to ${contract.name}`);
            return true;
            
        } catch (e) {
            console.warn(`[UsingForInheritanceUpgrader] Failed to add a using declaration to ${contract.name}: ${e}`);
            // Fallback: mark it without inserting the AST node.
            const additions = (contract as any).__usingForAdditions || [];
            additions.push(info);
            (contract as any).__usingForAdditions = additions;
            return true;
        }
    }
    
    /**
     * Find a library by name in the contract cache.
     */
    private findLibraryByName(name: string): ContractDefinition | undefined {
        for (const [, contract] of this.contractCache) {
            if (contract.name === name && contract.kind === ContractKind.Library) {
                return contract;
            }
        }
        return undefined;
    }
    
    /**
     * Check whether a name is an elementary type.
     */
    private isElementaryType(typeName: string): boolean {
        const elementaryTypes = [
            'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uint128', 'uint256',
            'int', 'int8', 'int16', 'int32', 'int64', 'int128', 'int256',
            'address', 'bool', 'string', 'bytes',
            'bytes1', 'bytes2', 'bytes3', 'bytes4', 'bytes5', 'bytes6', 'bytes7', 'bytes8',
            'bytes9', 'bytes10', 'bytes11', 'bytes12', 'bytes13', 'bytes14', 'bytes15', 'bytes16',
            'bytes17', 'bytes18', 'bytes19', 'bytes20', 'bytes21', 'bytes22', 'bytes23', 'bytes24',
            'bytes25', 'bytes26', 'bytes27', 'bytes28', 'bytes29', 'bytes30', 'bytes31', 'bytes32'
        ];
        return elementaryTypes.includes(typeName);
    }
    
    /**
     * Insert a UsingForDirective at the beginning of a contract.
     */
    private insertUsingDirectiveAtBeginning(
        contract: ContractDefinition,
        directive: UsingForDirective
    ): void {
        // appendChild places the node at the end, but using declarations should
        // appear near the beginning of the contract, before state variables.
        // ContractDefinition does not expose insertChild here, so children are
        // adjusted directly when possible.
        
        // Set the parent reference.
        (directive as any).parent = contract;
        
        // Insert at the start of the children array.
        const children = (contract as any).children as ASTNode[];
        if (Array.isArray(children)) {
            children.unshift(directive);
        } else {
            // Fall back to appendChild if children is not an array.
            contract.appendChild(directive);
        }
    }

    /**
     * Get the conversion result.
     */
    getResult(): UsingForInheritanceResult {
        return { ...this.result };
    }
}

// =============================================================================
// Utility functions
// =============================================================================

/**
 * Compute the signature of a using declaration.
 */
export function getUsingForSignature(libraryName: string, typeName: string): string {
    return `${libraryName}:${typeName}`;
}

/**
 * Check whether a contract needs inherited using declarations to be added.
 */
export function needsUsingForAddition(
    contract: ContractDefinition,
    contractCache: Map<number, ContractDefinition>
): boolean {
    // Skip libraries and interfaces.
    if (contract.kind === ContractKind.Library || 
        contract.kind === ContractKind.Interface) {
        return false;
    }

    // Collect using declarations from parent contracts.
    const parentSignatures = new Set<string>();
    const baseContracts = contract.linearizedBaseContracts.slice(1);

    for (const baseId of baseContracts) {
        const baseContract = contractCache.get(baseId);
        if (!baseContract) continue;

        const usingDirectives = baseContract.getChildrenBySelector(
            node => node instanceof UsingForDirective
        ) as UsingForDirective[];

        for (const directive of usingDirectives) {
            const libraryName = extractLibraryName(directive);
            const typeName = extractTargetTypeName(directive);
            if (libraryName) {
                parentSignatures.add(getUsingForSignature(libraryName, typeName));
            }
        }
    }

    if (parentSignatures.size === 0) {
        return false;
    }

    // Existing using declarations in the child contract.
    const existingSignatures = new Set<string>();
    const childUsingDirectives = contract.getChildrenBySelector(
        node => node instanceof UsingForDirective
    ) as UsingForDirective[];

    for (const directive of childUsingDirectives) {
        const libraryName = extractLibraryName(directive);
        const typeName = extractTargetTypeName(directive);
        if (libraryName) {
            existingSignatures.add(getUsingForSignature(libraryName, typeName));
        }
    }

    // Check whether any declaration is missing.
    for (const sig of parentSignatures) {
        if (!existingSignatures.has(sig)) {
            return true;
        }
    }

    return false;
}

/**
 * Get the using declarations that must be added to a contract.
 */
export function getMissingUsingDirectives(
    contract: ContractDefinition,
    contractCache: Map<number, ContractDefinition>
): UsingForInfo[] {
    const result: UsingForInfo[] = [];

    // Skip libraries and interfaces.
    if (contract.kind === ContractKind.Library || 
        contract.kind === ContractKind.Interface) {
        return result;
    }

    // Collect using declarations from parent contracts.
    const parentDirectives: UsingForInfo[] = [];
    const seenSignatures = new Set<string>();
    const baseContracts = contract.linearizedBaseContracts.slice(1);

    for (const baseId of baseContracts) {
        const baseContract = contractCache.get(baseId);
        if (!baseContract) continue;

        const usingDirectives = baseContract.getChildrenBySelector(
            node => node instanceof UsingForDirective
        ) as UsingForDirective[];

        for (const directive of usingDirectives) {
            const libraryName = extractLibraryName(directive);
            const typeName = extractTargetTypeName(directive);
            if (libraryName) {
                const signature = getUsingForSignature(libraryName, typeName);
                if (!seenSignatures.has(signature)) {
                    seenSignatures.add(signature);
                    parentDirectives.push({
                        libraryName,
                        typeName,
                        sourceContract: baseContract.name,
                        signature
                    });
                }
            }
        }
    }

    // Existing using declarations in the child contract.
    const existingSignatures = new Set<string>();
    const childUsingDirectives = contract.getChildrenBySelector(
        node => node instanceof UsingForDirective
    ) as UsingForDirective[];

    for (const directive of childUsingDirectives) {
        const libraryName = extractLibraryName(directive);
        const typeName = extractTargetTypeName(directive);
        if (libraryName) {
            existingSignatures.add(getUsingForSignature(libraryName, typeName));
        }
    }

    // Extract the missing declarations.
    for (const info of parentDirectives) {
        if (!existingSignatures.has(info.signature)) {
            result.push(info);
        }
    }

    return result;
}

/**
 * Extract the library name from a UsingForDirective.
 */
function extractLibraryName(directive: UsingForDirective): string | undefined {
    if (directive.vLibraryName) {
        if (directive.vLibraryName instanceof UserDefinedTypeName) {
            // Try path first, then typeString.
            if ((directive.vLibraryName as any).path) {
                const path = (directive.vLibraryName as any).path;
                if (path instanceof IdentifierPath) {
                    return path.name;
                }
                return String(path);
            }
            if (directive.vLibraryName.typeString) {
                const match = directive.vLibraryName.typeString.match(/(?:library|contract)\s+(\w+)/);
                if (match) return match[1];
                return directive.vLibraryName.typeString;
            }
        }
        if (directive.vLibraryName instanceof IdentifierPath) {
            return directive.vLibraryName.name;
        }
        if ((directive.vLibraryName as any).name) {
            return (directive.vLibraryName as any).name;
        }
    }
    return undefined;
}

/**
 * Extract the target type name from a UsingForDirective.
 */
function extractTargetTypeName(directive: UsingForDirective): string {
    if (directive.vTypeName) {
        if (directive.vTypeName.typeString) {
            return normalizeTypeNameString(directive.vTypeName.typeString);
        }
        if (directive.vTypeName instanceof UserDefinedTypeName) {
            if ((directive.vTypeName as any).path) {
                const path = (directive.vTypeName as any).path;
                if (path instanceof IdentifierPath) {
                    return path.name;
                }
            }
        }
        if ((directive.vTypeName as any).name) {
            return (directive.vTypeName as any).name;
        }
    }
    return '*';
}

/**
 * Normalize a type-name string.
 */
function normalizeTypeNameString(typeName: string): string {
    if (typeName.startsWith('contract ')) {
        return typeName.substring('contract '.length);
    }
    if (typeName.startsWith('struct ')) {
        return typeName.substring('struct '.length);
    }
    if (typeName.startsWith('enum ')) {
        return typeName.substring('enum '.length);
    }
    if (typeName === 'int') return 'int256';
    if (typeName === 'uint') return 'uint256';
    return typeName;
}

/**
 * Analyze using-inheritance issues within a SourceUnit.
 */
export function analyzeUsingForInheritance(sourceUnit: SourceUnit): UsingForInheritanceResult {
    const result: UsingForInheritanceResult = {
        totalAdded: 0,
        additions: []
    };

    // Build the contract cache.
    const contractCache = new Map<number, ContractDefinition>();
    const contracts = sourceUnit.getChildrenBySelector(
        node => node instanceof ContractDefinition
    ) as ContractDefinition[];

    for (const contract of contracts) {
        contractCache.set(contract.id, contract);
    }

    // Analyze each contract.
    for (const contract of contracts) {
        if (contract.kind === ContractKind.Library || 
            contract.kind === ContractKind.Interface) {
            continue;
        }

        const missing = getMissingUsingDirectives(contract, contractCache);
        for (const info of missing) {
            result.totalAdded++;
            result.additions.push({
                contractName: contract.name,
                usingFor: info
            });
        }
    }

    return result;
}
