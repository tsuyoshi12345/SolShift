/**
 * Recursive struct reference upgrader
 *
 * Since Solidity 0.5, cyclic struct references such as self-references and
 * mutually recursive references are restricted. This upgrader converts struct
 * members that participate in such cycles into ID-based references (`uint256`).
 *
 * Breaking change excerpt:
 *   Detection of cyclical dependencies in variables and structs is limited to
 *   256 recursive steps.
 *
 * Transformation example:
 *   struct Node {
 *       uint value;
 *       Node[] children;     // self-referential array
 *   }
 *   becomes
 *   struct Node {
 *       uint value;
 *       uint256[] childrenIds;  // converted to an ID array
 *   }
 *   // A mapping(uint256 => Node) nodes; may also be required and is emitted as a warning.
 *
 * Handled patterns:
 *   1. Direct self-reference: struct A { A a; }
 *   2. Self-reference through an array: struct A { A[] items; }
 *   3. Mutually recursive references: struct A { B b; } struct B { A a; }
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */
import {
    ASTContext,
    ASTNode,
    ContractDefinition,
    SourceUnit,
    StructDefinition,
    VariableDeclaration,
    ElementaryTypeName,
    UserDefinedTypeName,
    ArrayTypeName,
    DataLocation,
    Mutability,
    StateVariableVisibility
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Stores reference information for a struct.
 */
interface StructReferenceInfo {
    /** Struct name. */
    name: string;
    /** Set of other struct names referenced by this struct. */
    references: Set<string>;
}

/**
 * Information about a member involved in a cyclic reference.
 */
interface RecursiveMemberInfo {
    /** VariableDeclaration for the member. */
    member: VariableDeclaration;
    /** Name of the referenced struct. */
    referencedStructName: string;
    /** Whether the member is an array. */
    isArray: boolean;
    /** Size when the member is a fixed-length array. */
    arraySize?: string;
}

export class RecursiveStructUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'RecursiveStructUpgrader';
    readonly description = 'Convert recursive struct references to ID-based references';

    // Log of detected cyclic references.
    private detectedRecursions: Map<string, string[]> = new Map();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        // 1. Collect all struct definitions.
        const allStructs = this.collectAllStructs(node);
        
        if (allStructs.length === 0) {
            return;
        }

        // 2. Build the struct reference graph.
        const referenceGraph = this.buildReferenceGraph(allStructs);

        // 3. Detect cyclic references.
        const cyclicStructs = this.detectCyclicReferences(referenceGraph);

        if (cyclicStructs.size === 0) {
            return;
        }

        // 4. Transform members that participate in cyclic references.
        for (const structDef of allStructs) {
            this.transformRecursiveMembers(structDef, cyclicStructs, context);
        }
    }

    /**
     * Collect all struct definitions from the SourceUnit.
     */
    private collectAllStructs(sourceUnit: SourceUnit): StructDefinition[] {
        const structs: StructDefinition[] = [];

        // Structs directly under the SourceUnit.
        for (const child of sourceUnit.children) {
            if (child instanceof StructDefinition) {
                structs.push(child);
            }
            // Structs declared inside contracts.
            if (child instanceof ContractDefinition) {
                for (const contractChild of child.children) {
                    if (contractChild instanceof StructDefinition) {
                        structs.push(contractChild);
                    }
                }
            }
        }

        return structs;
    }

    /**
        * Build the reference graph for structs.
     */
    private buildReferenceGraph(structs: StructDefinition[]): Map<string, StructReferenceInfo> {
        const graph = new Map<string, StructReferenceInfo>();
        const structNames = new Set(structs.map(s => s.name));

        for (const structDef of structs) {
            const references = new Set<string>();

            // Check the members.
            for (const member of structDef.vMembers) {
                const refStructName = this.getReferencedStructName(member, structNames);
                if (refStructName) {
                    references.add(refStructName);
                }
            }

            graph.set(structDef.name, {
                name: structDef.name,
                references
            });
        }

        return graph;
    }

    /**
     * Get the name of the struct referenced by a member.
     */
    private getReferencedStructName(
        member: VariableDeclaration,
        validStructNames: Set<string>
    ): string | null {
        const vType = member.vType;
        if (!vType) {
            // Infer it from typeString.
            return this.extractStructNameFromTypeString(member.typeString, validStructNames);
        }

        // Direct reference via UserDefinedTypeName.
        if (vType instanceof UserDefinedTypeName) {
            const name = vType.name || this.extractNameFromPath(vType);
            if (validStructNames.has(name)) {
                return name;
            }
        }

        // ArrayTypeName case: inspect the base type.
        if (vType instanceof ArrayTypeName) {
            return this.getArrayBaseStructName(vType, validStructNames);
        }

        return null;
    }

    /**
     * Extract the name from a UserDefinedTypeName path.
     */
    private extractNameFromPath(udt: UserDefinedTypeName): string {
        // Read it from the path property or from typeString.
        if ((udt as any).path) {
            const path = (udt as any).path;
            if (typeof path === 'string') {
                return path.split('.').pop() || '';
            }
            if (path.name) {
                return path.name;
            }
        }
        
        // Fallback: extract it from typeString.
        const typeString = udt.typeString;
        if (typeString.startsWith('struct ')) {
            const name = typeString.slice('struct '.length);
            return name.split('.').pop() || name;
        }
        
        return udt.name || '';
    }

    /**
     * Check whether the base type of an array is a struct.
     */
    private getArrayBaseStructName(
        arrayType: ArrayTypeName,
        validStructNames: Set<string>
    ): string | null {
        const baseType = arrayType.vBaseType;
        
        if (baseType instanceof UserDefinedTypeName) {
            const name = baseType.name || this.extractNameFromPath(baseType);
            if (validStructNames.has(name)) {
                return name;
            }
        }
        
        // Nested arrays.
        if (baseType instanceof ArrayTypeName) {
            return this.getArrayBaseStructName(baseType, validStructNames);
        }

        return null;
    }

    /**
     * Extract a struct name from typeString.
     */
    private extractStructNameFromTypeString(
        typeString: string,
        validStructNames: Set<string>
    ): string | null {
        // Matches "struct Node", "struct Node[]", or "struct Contract.Node".
        const structMatch = typeString.match(/struct\s+([\w.]+)/);
        if (structMatch) {
            const fullName = structMatch[1];
            const shortName = fullName.split('.').pop() || fullName;
            if (validStructNames.has(shortName)) {
                return shortName;
            }
            if (validStructNames.has(fullName)) {
                return fullName;
            }
        }
        return null;
    }

    /**
        * Detect cyclic references using depth-first search.
        * @returns Set of struct names involved in a cycle.
     */
    private detectCyclicReferences(graph: Map<string, StructReferenceInfo>): Set<string> {
        const cyclicStructs = new Set<string>();
        const visited = new Set<string>();
        const recursionStack = new Set<string>();

        const dfs = (structName: string, path: string[]): boolean => {
            if (recursionStack.has(structName)) {
                // Cycle detected.
                const cycleStart = path.indexOf(structName);
                const cycle = path.slice(cycleStart);
                cycle.push(structName);
                
                // Record every struct involved in the cycle.
                for (const name of cycle) {
                    cyclicStructs.add(name);
                }
                
                this.detectedRecursions.set(structName, cycle);
                return true;
            }

            if (visited.has(structName)) {
                return false;
            }

            visited.add(structName);
            recursionStack.add(structName);

            const info = graph.get(structName);
            if (info) {
                for (const ref of info.references) {
                    if (dfs(ref, [...path, structName])) {
                        // Record the current struct as part of the cycle as well.
                        cyclicStructs.add(structName);
                    }
                }
            }

            recursionStack.delete(structName);
            return false;
        };

        for (const structName of graph.keys()) {
            if (!visited.has(structName)) {
                dfs(structName, []);
            }
        }

        return cyclicStructs;
    }

    /**
     * Transform members that participate in cyclic references.
     */
    private transformRecursiveMembers(
        structDef: StructDefinition,
        cyclicStructs: Set<string>,
        context: ASTContext
    ): void {
        const structNames = cyclicStructs;

        for (const member of structDef.vMembers) {
            const refInfo = this.analyzeRecursiveMember(member, structNames, structDef.name);
            if (!refInfo) continue;

            // Transform only self-references or members involved in a cycle.
            const isSelfRef = refInfo.referencedStructName === structDef.name;
            const isCyclicRef = cyclicStructs.has(structDef.name) && 
                               cyclicStructs.has(refInfo.referencedStructName);

            if (isSelfRef || isCyclicRef) {
                this.transformMemberToId(member, refInfo, context);
                this.logTransformation(structDef.name, member.name, refInfo);
            }
        }
    }

    /**
     * Analyze whether a member participates in a cyclic reference.
     */
    private analyzeRecursiveMember(
        member: VariableDeclaration,
        cyclicStructs: Set<string>,
        currentStructName: string
    ): RecursiveMemberInfo | null {
        const vType = member.vType;
        
        // UserDefinedTypeName case: direct reference.
        if (vType instanceof UserDefinedTypeName) {
            const name = vType.name || this.extractNameFromPath(vType);
            if (cyclicStructs.has(name)) {
                return {
                    member,
                    referencedStructName: name,
                    isArray: false
                };
            }
        }

        // ArrayTypeName case: array reference.
        if (vType instanceof ArrayTypeName) {
            const arrayInfo = this.analyzeArrayType(vType, cyclicStructs);
            if (arrayInfo) {
                return {
                    member,
                    referencedStructName: arrayInfo.structName,
                    isArray: true,
                    arraySize: arrayInfo.size
                };
            }
        }

        // If vType is missing, infer it from typeString.
        if (!vType && member.typeString) {
            const structMatch = member.typeString.match(/struct\s+([\w.]+)(\[\d*\])?/);
            if (structMatch) {
                const structName = structMatch[1].split('.').pop() || structMatch[1];
                const isArray = !!structMatch[2];
                const arraySize = structMatch[2]?.match(/\[(\d+)\]/)?.[1];
                
                if (cyclicStructs.has(structName)) {
                    return {
                        member,
                        referencedStructName: structName,
                        isArray,
                        arraySize
                    };
                }
            }
        }

        return null;
    }

    /**
     * Analyze an array type.
     */
    private analyzeArrayType(
        arrayType: ArrayTypeName,
        cyclicStructs: Set<string>
    ): { structName: string; size?: string } | null {
        const baseType = arrayType.vBaseType;
        
        // Read the size for fixed-length arrays.
        let size: string | undefined;
        if ((arrayType as any).vLength) {
            const lengthNode = (arrayType as any).vLength;
            if (lengthNode && (lengthNode as any).value) {
                size = (lengthNode as any).value;
            }
        }

        if (baseType instanceof UserDefinedTypeName) {
            const name = baseType.name || this.extractNameFromPath(baseType);
            if (cyclicStructs.has(name)) {
                return { structName: name, size };
            }
        }

        // Nested arrays are not supported yet.
        return null;
    }

    /**
     * Convert the member to an ID-based reference.
     */
    private transformMemberToId(
        member: VariableDeclaration,
        info: RecursiveMemberInfo,
        context: ASTContext
    ): void {
        const newId = this.getNextId(context);

        // New variable name: original name + Id or Ids.
        const newName = info.isArray 
            ? `${member.name}Ids`
            : `${member.name}Id`;

        // Build the replacement type.
        if (info.isArray) {
            // Convert to uint256[].
            // Constructor: (id, src, typeString, typeIdentifier, name, stateMutability?)
            const uint256Type = new ElementaryTypeName(
                newId,
                member.src,
                'uint256',      // typeString
                't_uint256',    // typeIdentifier
                'uint256'       // name
                // stateMutability is omitted because it is not needed for uint256.
            );
            // Register in the context.
            context.register(uint256Type);

            const uint256ArrayType = new ArrayTypeName(
                newId + 1,
                member.src,
                'uint256[]',
                't_array$_t_uint256_$dyn',
                uint256Type
            );
            // Register in the context.
            context.register(uint256ArrayType);

            // Preserve the size when the original array was fixed-length.
            if (info.arraySize) {
                (uint256ArrayType as any).typeString = `uint256[${info.arraySize}]`;
            }

            (member as any).vType = uint256ArrayType;
            (member as any).typeString = info.arraySize 
                ? `uint256[${info.arraySize}]`
                : 'uint256[]';
        } else {
            // Convert to uint256.
            // Constructor: (id, src, typeString, typeIdentifier, name, stateMutability?)
            const uint256Type = new ElementaryTypeName(
                newId,
                member.src,
                'uint256',      // typeString
                't_uint256',    // typeIdentifier
                'uint256'       // name
                // stateMutability is omitted because it is not needed for uint256.
            );
            // Register in the context.
            context.register(uint256Type);

            (member as any).vType = uint256Type;
            (member as any).typeString = 'uint256';
        }

        // Update the variable name.
        (member as any).name = newName;
    }

    /**
     * Log the transformation.
     */
    private logTransformation(
        structName: string,
        originalMemberName: string,
        info: RecursiveMemberInfo
    ): void {
        const newName = info.isArray ? `${originalMemberName}Ids` : `${originalMemberName}Id`;
        const newType = info.isArray 
            ? (info.arraySize ? `uint256[${info.arraySize}]` : 'uint256[]')
            : 'uint256';

        console.warn(
            `[RecursiveStruct] ${structName}.${originalMemberName} (${info.referencedStructName}${info.isArray ? '[]' : ''}) → ` +
            `${structName}.${newName} (${newType})`
        );
        console.warn(
            `  Consider adding mapping(uint256 => ${info.referencedStructName}).`
        );
    }

    /**
     * Get the next available ID.
     */
    private getNextId(context: ASTContext): number {
        try {
            const lastId = (context as any).lastId || (context as any)._lastId || 1000000;
            return lastId + 1;
        } catch {
            return 1000000;
        }
    }

    /**
     * Get the list of detected cyclic references.
     */
    getDetectedRecursions(): Map<string, string[]> {
        return this.detectedRecursions;
    }
}
