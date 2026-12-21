import { redactSecrets } from "./secret-filter.js";

const sampleCode = `
const jwtSecret = "my-super-secret-key";
const apiKey = "sk_test_12345678901234567890";
const password = "admin123";

const normalVariable = "Hello World";

const authorization = "Bearer abcdef123456789";

const awsKey = "AKIAIOSFODNN7EXAMPLE";
`;

const result = redactSecrets(sampleCode);

console.log("\nOriginal Content:\n");
console.log(sampleCode);

console.log("\nSanitized Content:\n");
console.log(result.content);

console.log("\nTotal Redactions:", result.redactions);