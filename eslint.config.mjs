import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['**/dist/**', '**/build/**', '**/node_modules/**'] },
    {
        files: ['web/**/*.{js,mjs}'],
        languageOptions: { globals: globals.browser },
        rules: {
            ...js.configs.recommended.rules,
            eqeqeq: 'error',
            'no-eval': 'error',
            'no-implied-eval': 'error',
            'no-new-func': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
        },
    },
    {
        files: ['web/**/*.test.{js,mjs}', 'web/**/tests/**/*.{js,mjs}'],
        languageOptions: { globals: globals.node },
    },
];
