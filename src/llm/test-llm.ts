import "dotenv/config";

const OLLAMA_BASE_URL =
    process.env.OLLAMA_BASE_URL || "http://localhost:11434";

const LLM_MODEL =
    process.env.OLLAMA_LLM_MODEL || "qwen2.5:3b";

async function testLLM() {

    console.log(`Testing LLM: ${LLM_MODEL}`);

    const response = await fetch(
        `${OLLAMA_BASE_URL}/api/chat`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model: LLM_MODEL,
                messages: [
                    {
                        role: "user",
                        content: "Explain what JWT authentication is in simple terms."
                    }
                ],
                stream: false
            })
        }
    );

    if (!response.ok) {
        throw new Error(await response.text());
    }

    const data = await response.json() as {
        message: {
            content: string;
        };
    };

    console.log("\nLLM Response:\n");
    console.log(data.message.content);

    console.log("\nLLM TEST COMPLETED!");
}

testLLM().catch(console.error);