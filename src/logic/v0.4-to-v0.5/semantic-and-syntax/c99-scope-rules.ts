/**
 * C99ScopeRulesUpgrader - Adapt to C99-style scoping rules
 *
 * Solidity 0.5 introduced C99-style scoping rules for local function variables.
 * In other words, a variable can be used only after it is declared, and only
 * within the same scope or a nested scope.
 * Variables declared in the initialization block of a for loop remain valid
 * throughout the loop.
 *
 * In 0.4.x, variables were function-scoped like JavaScript's var (hoisted),
 * but from 0.5.x onward they are block-scoped.
 *
 * Transformation algorithm:
 * 0. Split self-referencing initializers: when a variable is referenced in its
 *    own initializer, separate the declaration and assignment
 *    - Example: Type x = func(x); → Type x; x = func(x);
 *    - In 0.4.x, the variable's default value was used because of hoisting
 * 1. Collect variable declarations: traverse the AST and record every variable
 *    declaration and its scope
 * 2. Check variable references: find every use of the variable (Identifier)
 * 3. Detect scope violations:
 *    - The reference is outside the block where the variable is declared
 *    - The reference appears before the declaration (use before declaration)
 * 4. Rewrite the code:
 *    - Move the relevant declaration to the top of the function, or to the
 *      start of the outermost common block referenced by all uses
 *    - Leave only the initializer assignment at the original declaration site
 *
 * Transformation example:
 *   // Before (0.4.x - function scope)
 *   function test() {
 *       x = 10;           // used before declaration (allowed in 0.4.x)
 *       if (true) {
 *           uint x = 5;   // declared here
 *       }
 *       y = x;            // references a variable from another scope (allowed in 0.4.x)
 *   }
 *
 *   // After (0.5.x - block scope)
 *   function test() {
 *       uint x;           // moved to the top of the function
 *       x = 10;
 *       if (true) {
 *           x = 5;        // assignment only
 *       }
 *       y = x;
 *   }
 *
 * Self-referencing initializer example:
 *   // Before (0.4.x)
 *   MyStruct memory data = processData(data);  // data is referenced in its own initializer
 *
 *   // After (0.5.x)
 *   MyStruct memory data;                      // declaration (initialized with the default value)
 *   data = processData(data);                  // assignment (pass the default value as the argument)
 *
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    Block,
    VariableDeclaration,
    VariableDeclarationStatement,
    Identifier,
    ForStatement,
    Statement,
    Expression,
    ExpressionStatement,
    Assignment,
    DataLocation,
    Mutability,
    StateVariableVisibility,
    FunctionCall,
    MemberAccess
} from 'solc-typed-ast';

import { BaseASTUpgrader } from '../../base';

/**
 * Variable declaration metadata
 */
interface VariableInfo {
    declaration: VariableDeclaration;
    declarationStatement: VariableDeclarationStatement;
    block: Block | ForStatement;
    blockDepth: number;
    srcPosition: number;  // Source position, used for ordering.
}

/**
 * Variable reference metadata
 */
interface ReferenceInfo {
    identifier: Identifier;
    block: Block | ForStatement | null;
    blockDepth: number;
    srcPosition: number;
}

/**
 * Scope violation metadata
 */
interface ScopeViolation {
    variableName: string;
    variableInfo: VariableInfo;
    references: ReferenceInfo[];
    violationType: 'out-of-scope' | 'before-declaration' | 'both';
}

export class C99ScopeRulesUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'C99ScopeRulesUpgrader';
    readonly description = 'Adapt to C99-style scoping rules (move variable declarations to the beginning of the block)';

    private context: ASTContext | null = null;
    private nextIdCounter: number = 0;

    /**
     * Supports SourceUnit only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Main entry point.
     */
    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.nextIdCounter = context.lastId + 1;

        // Process all contracts.
        for (const contract of sourceUnit.vContracts) {
            this.processContract(contract);
        }

        // Process free functions as well.
        for (const func of sourceUnit.vFunctions) {
            if (func.vBody) {
                this.processFunction(func);
            }
        }
    }

    /**
     * Get the next ID.
     */
    private getNextId(): number {
        return this.nextIdCounter++;
    }

    /**
     * Process every function in the contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const func of contract.vFunctions) {
            if (func.vBody) {
                this.processFunction(func);
            }
        }

        // Process modifiers as well.
        for (const modifier of contract.vModifiers) {
            if (modifier.vBody) {
                this.processFunctionBody(modifier.vBody);
            }
        }
    }

    /**
     * Process a function.
     */
    private processFunction(func: FunctionDefinition): void {
        if (!func.vBody) return;
        this.processFunctionBody(func.vBody);
    }

    /**
     * Process a function body.
     */
    private processFunctionBody(body: Block): void {
        // 0. Split self-referencing initializers into declaration and assignment.
        this.splitSelfReferencingDeclarations(body);

        // 1. Collect variable declarations.
        const variableMap = this.collectVariableDeclarations(body);

        // 2. Collect variable references.
        const referenceMap = this.collectVariableReferences(body, variableMap);

        // 3. Detect scope violations.
        const violations = this.detectScopeViolations(variableMap, referenceMap);

        // 4. Fix any violations found.
        for (const violation of violations) {
            this.fixScopeViolation(body, violation);
        }
    }

    // =========================================================================
    // Step 0: Split self-referencing initializers
    // =========================================================================

    /**
     * Detect self-referencing initializers and split them into declaration and assignment.
     *
     * Pattern: Type x = func(x);  (x is referenced in its own initializer)
     * After transformation:
     *   Type x;           (declaration only, initialized with the default value)
     *   x = func(x);      (assignment statement)
     *
     * In 0.4.x, the variable's default value was used because of hoisting.
     * Under 0.5.x block scoping, the variable would instead be referenced before
     * it is defined, which causes an error.
     * Splitting declaration and assignment preserves the 0.4.x semantics.
     */
    private splitSelfReferencingDeclarations(body: Block): void {
        this.walkAndSplitSelfRefs(body);
    }

    /**
     * Recursively walk blocks and split self-referencing initializers.
     * Process in depth-first order, starting with inner blocks.
     */
    private walkAndSplitSelfRefs(node: ASTNode): void {
        // Recurse into child nodes first (depth-first).
        for (const child of node.children) {
            this.walkAndSplitSelfRefs(child);
        }

        // For blocks, inspect each statement.
        if (node instanceof Block) {
            const stmts = [...node.vStatements];
            // Walk backward to avoid index shifts while editing.
            for (let i = stmts.length - 1; i >= 0; i--) {
                const stmt = stmts[i];
                if (stmt instanceof VariableDeclarationStatement && stmt.vInitialValue) {
                    if (this.hasSelfReferenceInInit(stmt)) {
                        this.splitSelfRefDeclaration(node, stmt);
                    }
                }
            }
        }
    }

    /**
     * Check whether the initializer of a VariableDeclarationStatement references
     * the variable being declared.
     *
     * Example: uint x = func(x);  → x is referenced inside func(x)
     */
    private hasSelfReferenceInInit(stmt: VariableDeclarationStatement): boolean {
        if (!stmt.vInitialValue) return false;

        // Do not split the tuple assignment pattern generated by
        // LowLevelCallTupleUpgrader: (bool, bytes memory) = addr.call().
        if (this.isLowLevelCallInit(stmt.vInitialValue)) {
            return false;
        }

        const declaredIds = new Set<number>();
        const declaredNames = new Set<string>();

        for (const decl of stmt.vDeclarations) {
            if (decl) {
                declaredIds.add(decl.id);
                declaredNames.add(decl.name);
            }
        }

        return this.containsSelfReference(stmt.vInitialValue, declaredIds, declaredNames);
    }

    /**
     * Recursively check whether the AST node contains a reference to a given variable.
     */
    private containsSelfReference(
        node: ASTNode,
        declaredIds: Set<number>,
        declaredNames: Set<string>
    ): boolean {
        if (node instanceof Identifier) {
            // Use referencedDeclaration for an exact match whenever possible.
            const refDecl = (node as any).referencedDeclaration;
            if (refDecl !== undefined && refDecl !== null && declaredIds.has(refDecl)) {
                return true;
            }
            // Fall back to the variable name when referencedDeclaration is unavailable.
            if ((refDecl === undefined || refDecl === null) && declaredNames.has(node.name)) {
                return true;
            }
        }

        for (const child of node.children) {
            if (this.containsSelfReference(child, declaredIds, declaredNames)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Check whether the initializer is a low-level call
     * (call/delegatecall/staticcall).
     * The pattern generated by LowLevelCallTupleUpgrader,
     * (bool, bytes memory) = addr.call(), is not self-referential and must not be split.
     */
    private isLowLevelCallInit(initValue: Expression): boolean {
        if (initValue instanceof FunctionCall) {
            const callee = initValue.vExpression;
            if (callee instanceof MemberAccess) {
                const member = callee.memberName;
                if (member === 'call' || member === 'delegatecall' || member === 'staticcall') {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Split a self-referencing VariableDeclarationStatement into declaration and assignment.
     *
     * Insert a new declaration without an initializer before the original VDS,
     * then convert the original VDS into an assignment statement.
     *
     * Before: Type x = func(x);
     * After:  Type x;              ← new VDS without an initializer
     *         x = func(x);         ← original VDS converted to an assignment
     */
    private splitSelfRefDeclaration(block: Block, declStmt: VariableDeclarationStatement): void {
        if (!this.context) return;

        const decl = declStmt.vDeclarations[0];
        if (!decl || !declStmt.vInitialValue) return;

        try {
            // 1. Create a variable declaration without an initializer.
            const newDeclaration = this.createDeclarationWithoutInit(decl);
            if (!newDeclaration) return;

            // Create the new VariableDeclarationStatement.
            const newDeclStmt = new VariableDeclarationStatement(
                this.getNextId(),
                declStmt.src,
                [newDeclaration.id],
                [newDeclaration],
                undefined  // No initializer.
            );
            this.context.register(newDeclStmt);
            (newDeclaration as any).parent = newDeclStmt;

            // 2. Insert the new declaration before the original VDS.
            block.insertBefore(newDeclStmt, declStmt);

            // 3. Convert the original VDS into an assignment statement.
            this.convertDeclarationToAssignment(declStmt);

            console.log(`[APPLIED] C99ScopeRulesUpgrader: Split self-referencing initializer: ${decl.name}`);

        } catch (e) {
            console.warn(`[C99ScopeRules] Failed to split self-referencing declaration for ${decl.name}: ${e}`);
        }
    }

    /**
     * Collect variable declarations.
     */
    private collectVariableDeclarations(body: Block): Map<string, VariableInfo> {
        const variableMap = new Map<string, VariableInfo>();

        const collectFromBlock = (block: Block | ForStatement, depth: number) => {
            const statements = block instanceof Block ? block.vStatements : [];
            
            for (const stmt of statements) {
                if (stmt instanceof VariableDeclarationStatement) {
                    for (const decl of stmt.vDeclarations) {
                        if (decl && decl.name) {
                            variableMap.set(decl.name, {
                                declaration: decl,
                                declarationStatement: stmt,
                                block: block,
                                blockDepth: depth,
                                srcPosition: this.getSrcPosition(stmt.src)
                            });
                        }
                    }
                }

                // Recursively process nested blocks.
                this.processNestedStatements(stmt, depth, collectFromBlock);
            }

            // Also process the initialization part of a ForStatement.
            if (block instanceof ForStatement && block.vInitializationExpression) {
                const init = block.vInitializationExpression;
                if (init instanceof VariableDeclarationStatement) {
                    for (const decl of init.vDeclarations) {
                        if (decl && decl.name) {
                            variableMap.set(decl.name, {
                                declaration: decl,
                                declarationStatement: init,
                                block: block,
                                blockDepth: depth,
                                srcPosition: this.getSrcPosition(init.src)
                            });
                        }
                    }
                }
            }
        };

        collectFromBlock(body, 0);
        return variableMap;
    }

    /**
     * Process nested statements.
     *
     * else-if pattern: recurse even when vFalseBody is an IfStatement rather than a Block.
     * ForStatement: pass the ForStatement itself to the callback so variable
     * declarations in vInitializationExpression are collected too.
     */
    private processNestedStatements(
        stmt: Statement,
        currentDepth: number,
        callback: (block: Block | ForStatement, depth: number) => void
    ): void {
        // if statement
        if ('vTrueBody' in stmt) {
            const trueBody = (stmt as any).vTrueBody;
            if (trueBody instanceof Block) {
                callback(trueBody, currentDepth + 1);
            } else if (trueBody) {
                // If vTrueBody is not a Block (single-statement if), recurse into it.
                this.processNestedStatements(trueBody, currentDepth, callback);
            }
        }
        if ('vFalseBody' in stmt) {
            const falseBody = (stmt as any).vFalseBody;
            if (falseBody instanceof Block) {
                callback(falseBody, currentDepth + 1);
            } else if (falseBody) {
                // If vFalseBody is an IfStatement (else-if pattern), recurse into it.
                this.processNestedStatements(falseBody, currentDepth, callback);
            }
        }

        // for statement (check ForStatement first because it also has vBody)
        if (stmt instanceof ForStatement) {
            callback(stmt, currentDepth + 1);
            if (stmt.vBody instanceof Block) {
                callback(stmt.vBody, currentDepth + 2);
            }
            return; // vBody was already handled above; avoid processing it twice below.
        }

        // while/do-while (statements other than ForStatement that have vBody)
        if ('vBody' in stmt && (stmt as any).vBody instanceof Block) {
            callback((stmt as any).vBody, currentDepth + 1);
        }

        // block
        if (stmt instanceof Block) {
            callback(stmt, currentDepth + 1);
        }
    }

    /**
     * Collect variable references.
     */
    private collectVariableReferences(
        body: Block,
        variableMap: Map<string, VariableInfo>
    ): Map<string, ReferenceInfo[]> {
        const referenceMap = new Map<string, ReferenceInfo[]>();

        const collectFromNode = (node: ASTNode, currentBlock: Block | ForStatement | null, depth: number) => {
            if (node instanceof Identifier) {
                const name = node.name;
                if (variableMap.has(name)) {
                    if (!referenceMap.has(name)) {
                        referenceMap.set(name, []);
                    }
                    referenceMap.get(name)!.push({
                        identifier: node,
                        block: currentBlock,
                        blockDepth: depth,
                        srcPosition: this.getSrcPosition(node.src)
                    });
                }
            }

            // Recurse into child nodes.
            for (const child of node.children) {
                let nextBlock = currentBlock;
                let nextDepth = depth;

                if (child instanceof Block) {
                    nextBlock = child;
                    nextDepth = depth + 1;
                } else if (child instanceof ForStatement) {
                    nextBlock = child;
                    nextDepth = depth + 1;
                }

                collectFromNode(child, nextBlock, nextDepth);
            }
        };

        collectFromNode(body, body, 0);
        return referenceMap;
    }

    /**
     * Detect scope violations.
     */
    private detectScopeViolations(
        variableMap: Map<string, VariableInfo>,
        referenceMap: Map<string, ReferenceInfo[]>
    ): ScopeViolation[] {
        const violations: ScopeViolation[] = [];

        for (const [name, varInfo] of variableMap) {
            const references = referenceMap.get(name) || [];
            const violatingRefs: ReferenceInfo[] = [];
            let hasOutOfScope = false;
            let hasBeforeDeclaration = false;

            for (const ref of references) {
                // Check for references that appear before the declaration.
                if (ref.srcPosition < varInfo.srcPosition) {
                    violatingRefs.push(ref);
                    hasBeforeDeclaration = true;
                    continue;
                }

                // Check for out-of-scope references.
                if (!this.isInScope(ref, varInfo)) {
                    violatingRefs.push(ref);
                    hasOutOfScope = true;
                }
            }

            if (violatingRefs.length > 0) {
                let violationType: 'out-of-scope' | 'before-declaration' | 'both';
                if (hasOutOfScope && hasBeforeDeclaration) {
                    violationType = 'both';
                } else if (hasOutOfScope) {
                    violationType = 'out-of-scope';
                } else {
                    violationType = 'before-declaration';
                }

                violations.push({
                    variableName: name,
                    variableInfo: varInfo,
                    references: violatingRefs,
                    violationType
                });
            }
        }

        return violations;
    }

    /**
     * Check whether a reference is inside the variable's scope.
     */
    private isInScope(ref: ReferenceInfo, varInfo: VariableInfo): boolean {
        // OK if it is in the same block.
        if (ref.block === varInfo.block) {
            return true;
        }

        // OK if the reference is in a deeper nested block whose parent chain includes the declaration block.
        if (ref.blockDepth > varInfo.blockDepth) {
            return this.isDescendantBlock(ref.block, varInfo.block);
        }

        return false;
    }

    /**
     * Check whether one block is a descendant of another.
     */
    private isDescendantBlock(
        child: Block | ForStatement | null,
        parent: Block | ForStatement
    ): boolean {
        if (!child) return false;

        let current: ASTNode | undefined = child;
        while (current) {
            if (current === parent) {
                return true;
            }
            current = current.parent;
        }
        return false;
    }

    /**
     * Fix a scope violation.
     */
    private fixScopeViolation(functionBody: Block, violation: ScopeViolation): void {
        if (!this.context) return;

        const { variableInfo, references } = violation;
        const { declaration, declarationStatement } = variableInfo;

        // Find the outermost common block, which is usually the function body.
        const targetBlock = this.findCommonAncestorBlock(functionBody, references, variableInfo);
        
        if (!targetBlock || targetBlock === variableInfo.block) {
            // No fix needed, or it cannot be fixed safely.
            return;
        }

        try {
            // 1. Add a variable declaration without an initializer at the top of the function.
            const newDeclaration = this.createDeclarationWithoutInit(declaration);
            if (!newDeclaration) return;

            // Create the new VariableDeclarationStatement.
            const newDeclStmt = new VariableDeclarationStatement(
                this.getNextId(),
                declarationStatement.src,
                [newDeclaration.id],
                [newDeclaration],
                undefined  // No initializer.
            );
            this.context.register(newDeclStmt);
            (newDeclaration as any).parent = newDeclStmt;

            // Insert it at the beginning of the function body.
            functionBody.insertAtBeginning(newDeclStmt);

            // 2. Convert the original declaration into an assignment.
            this.convertDeclarationToAssignment(declarationStatement);

            console.log(
                `[APPLIED] C99ScopeRulesUpgrader: Fixed scope violation - ` +
                `moved variable '${violation.variableName}' to the start of the function ` +
                `(${violation.violationType})`
            );

        } catch (e) {
            console.warn(`[C99ScopeRules] Failed to fix scope violation for ${violation.variableName}: ${e}`);
        }
    }

    /**
     * Find the common ancestor block.
     */
    private findCommonAncestorBlock(
        functionBody: Block,
        references: ReferenceInfo[],
        varInfo: VariableInfo
    ): Block | null {
        // Find the shallowest reference depth.
        let minDepth = varInfo.blockDepth;
        for (const ref of references) {
            if (ref.blockDepth < minDepth) {
                minDepth = ref.blockDepth;
            }
        }

        // If minDepth is 0, the common block is the function body.
        if (minDepth === 0) {
            return functionBody;
        }

        // Otherwise, return the function body as the safe fallback.
        return functionBody;
    }

    /**
     * Create a variable declaration without an initializer.
     */
    private createDeclarationWithoutInit(original: VariableDeclaration): VariableDeclaration | null {
        if (!this.context) return null;

        const newDecl = new VariableDeclaration(
            this.getNextId(),
            original.src,
            false,  // constant
            false,  // indexed
            original.name,
            original.scope,
            false,  // stateVariable
            original.storageLocation || DataLocation.Default,
            StateVariableVisibility.Default,
            Mutability.Mutable,
            original.typeString || 'uint256',
            undefined,       // typeIdentifier
            undefined,       // documentation
            original.vType   // typeName - reuse the original type node
        );
        this.context.register(newDecl);

        return newDecl;
    }

    /**
     * Convert a declaration statement into an assignment statement.
     */
    private convertDeclarationToAssignment(declStmt: VariableDeclarationStatement): void {
        if (!this.context) return;
        if (!declStmt.vInitialValue) return;  // Do nothing when there is no initializer.

        const decl = declStmt.vDeclarations[0];
        if (!decl) return;

        try {
            // Create the Identifier.
            const identifier = new Identifier(
                this.getNextId(),
                decl.src,
                decl.typeString || 'uint256',
                undefined,
                decl.name,
                decl.id
            );
            this.context.register(identifier);

            // Create the Assignment.
            const assignment = new Assignment(
                this.getNextId(),
                declStmt.src,
                decl.typeString || 'uint256',
                undefined,
                '=',
                identifier,
                declStmt.vInitialValue
            );
            this.context.register(assignment);
            (identifier as any).parent = assignment;
            (declStmt.vInitialValue as any).parent = assignment;

            // Create the ExpressionStatement.
            // Constructor: (id, src, expression, documentation?, raw?)
            const exprStmt = new ExpressionStatement(
                this.getNextId(),
                declStmt.src,
                assignment,
                undefined  // documentation
            );
            this.context.register(exprStmt);
            (assignment as any).parent = exprStmt;

            // Update the parent node's statements / vInitializationExpression.
            const parent = declStmt.parent;
            if (parent instanceof Block) {
                parent.replaceChild(exprStmt, declStmt);
            } else if (parent instanceof ForStatement) {
                // Replace the ForStatement initializer: for (uint j = 0; ...) → for (j = 0; ...)
                (parent as any).vInitializationExpression = exprStmt;
                (exprStmt as any).parent = parent;
            }
        } catch (e) {
            console.warn(`[C99ScopeRules] Failed to convert declaration to assignment: ${e}`);
        }
    }

    /**
     * Extract the position from an src string.
     */
    private getSrcPosition(src: string): number {
        const parts = src.split(':');
        return parseInt(parts[0], 10) || 0;
    }
}
