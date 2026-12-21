import { generateResponse } from "./llm-service.js";

async function testLLMService() {

    const result = await generateResponse([
        {
            role: "system",
            content: "You are a helpful software development assistant."
        },
        {
            role: "user",
            content: "Explain the difference between authentication and authorization."
        }
    ]);

    console.log("\nLLM MODEL:", result.model);

    console.log("\nGENERATED ANSWER:\n");
    console.log(result.content);

    console.log("\nSTATISTICS:");
    console.log("Prompt Tokens:", result.promptTokens);
    console.log("Completion Tokens:", result.completionTokens);
    console.log("Total Duration:", result.totalDuration);

    console.log("\nTEST COMPLETED!");
}

testLLMService().catch(console.error);