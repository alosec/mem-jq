# System Patterns - Mem-JQ

## Core Design Patterns

### Single-Purpose MCP Server
**Pattern**: One tool, one responsibility
- Server provides exactly one tool: `query_memory_with_jq_select`
- Clear, focused interface without feature bloat
- Easy to test, debug, and maintain

### Data Pipeline Architecture
**Pattern**: Transform → Filter → Query → Format
```
JSONL Files → Object Validation → JSON Array → jq Query → Formatted Results
```
- Each stage has single responsibility
- Type safety at each boundary
- Error handling at each stage

### Subprocess Command Pattern
**Pattern**: External tool integration via child processes
- Use `spawn()` for jq execution rather than JS jq libraries
- Leverage mature, battle-tested jq implementation
- Clear separation between Node.js and jq concerns

## Query Design Patterns

### Safe Property Access Pattern
**Pattern**: Type-check before property access
```jq
# Good: Type-safe access
.[] | select(.message) | select(.message.content | type == "string")

# Bad: Unsafe indexing
.[] | select(.message.content[0].text)
```

### Content Search Pattern
**Pattern**: Use `tostring | test()` for universal search
```jq
# Works across varied content types
.[] | select(.message.content | tostring | test("keyword"))
```

### Temporal Filtering Pattern
**Pattern**: Always bound large queries by time
```jq
# Essential for performance
.[] | select(.timestamp > "2025-08-10") | ...
```

### Conditional Object Construction Pattern
**Pattern**: Build results with controlled fields
```jq
# Safe field extraction
{timestamp, type, content: (.message.content | if type == "string" then . else "complex" end)}
```

## Error Handling Patterns

### Graceful Degradation
**Pattern**: Partial success over complete failure
- Continue processing when individual JSONL lines fail to parse
- Collect warnings rather than throwing on minor issues
- Return partial results with warning metadata

### Connection Resilience
**Pattern**: Anticipate MCP connection drops
- Queries can timeout or disconnect
- Tool should be stateless and re-runnable
- No persistent state that requires cleanup

### Input Validation
**Pattern**: Validate early, fail fast
- Check jq query patterns for obvious issues
- Validate parameters before expensive operations
- Provide clear error messages for debugging

## Performance Patterns

### Dataset Partitioning
**Pattern**: Filter data before expensive operations
- Use project parameter to reduce dataset size
- Apply time bounds early in query pipeline
- Limit result sets to reasonable sizes

### Query Optimization
**Pattern**: Prefer simple, fast operations
- Avoid deep nesting in jq expressions
- Use built-in jq functions over complex custom logic
- Cache-friendly patterns (consistent query structure)

### Resource Management
**Pattern**: Explicit limits and timeouts
- Maximum result limits (1000 items)
- Reasonable execution timeouts
- Memory-conscious data processing

## Security Patterns

### Content Sanitization
**Pattern**: Filter sensitive data by default
- Path sanitization (full paths → ~/relative)
- Content length limits for large tool results
- Optional safe mode for sensitive content

### Query Sandboxing
**Pattern**: Restrict dangerous operations
- Block command substitution patterns
- Prevent system command execution
- Validate jq expressions before execution

### Principle of Least Exposure
**Pattern**: Minimize data surface area
- Only expose necessary metadata in results
- Conditional project lists (not always all 29 projects)
- Filter content based on user context

## Integration Patterns

### MCP Protocol Compliance
**Pattern**: Follow standard MCP patterns
- Proper tool schema definition
- Standard error response formats
- Consistent parameter naming conventions

### Tool Description as Documentation
**Pattern**: Embed usage guidance in tool definition
- Working query patterns in description
- Anti-patterns and warnings
- Performance guidance inline

### Configuration Management
**Pattern**: Environment-based configuration
- User-level MCP server installation
- Home directory path detection
- Graceful handling of missing dependencies

## Data Access Patterns

### Conversation Threading
**Pattern**: Follow parentUuid chains for context
```jq
# Find conversation thread
.[] | select(.parentUuid == "target-uuid" or .uuid == "target-uuid")
```

### Session Aggregation
**Pattern**: Group by sessionId for conversation analysis
```jq
# Analyze conversation sessions
group_by(.sessionId) | map({session: .[0].sessionId, messages: length})
```

### Tool Usage Analysis
**Pattern**: Extract tool execution patterns
```jq
# Find tool usage patterns
.[] | select(.toolUseResult) | {tool: .toolUseResult.type, session: .sessionId}
```

### Content Type Handling
**Pattern**: Handle varied message content structures
```jq
# Safely extract content regardless of structure
.message.content | if type == "string" then . else (if type == "array" then .[0].text // .[0].content else "complex" end) end
```

## Anti-Patterns to Avoid

### Unsafe Array Indexing
❌ `.message.content[0].text` - Fails when content is string
✅ `.message.content | if type == "array" then .[0].text else . end`

### Unbound Queries
❌ `.[] | select(.type == "assistant")` on full dataset
✅ `.[] | select(.timestamp > "date" and .type == "assistant")`

### Deep Nesting Without Type Checks
❌ `.message.content[].tool_use.input.file_path`
✅ `.message | select(.content | type == "array") | .content[] | select(.tool_use) | .tool_use.input.file_path`

### Always Including Full Project Lists
❌ `projects: allProjectDirectories` in every response
✅ `projectsQueried: relevantProjects` only when needed