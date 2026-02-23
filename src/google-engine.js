const fs = require('fs');
const {
    extractNodes,
    getNestedValue,
    setNestedValue,
    needsTranslation,
    protectPlaceholders,
    restorePlaceholders
} = require('./utils');

const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
const BATCH_SIZE = 40;

async function translateSingleGTX(text, targetLang) {
    if (!text.trim()) return text;

    const params = new URLSearchParams({
        client: 'gtx',
        sl: 'auto',
        tl: targetLang,
        dt: 't',
        q: text
    });

    const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;

    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`GTX Fetch Error: ${response.status}`);
    }

    const data = await response.json();

    let translatedText = '';
    if (data && data[0] && Array.isArray(data[0])) {
        for (const segment of data[0]) {
            if (segment[0]) {
                translatedText += segment[0];
            }
        }
    }
    return translatedText || text;
}

async function runGoogleTranslate(templatePath, targetLang, outputPath) {
    console.log('加载源模板文件...');
    const sourceData = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    const allNodes = extractNodes(sourceData);

    console.log(`\n>>> 正在使用 Google Translate 处理语言: ${targetLang}`);

    let translatedData = {};
    if (fs.existsSync(outputPath)) {
        try {
            translatedData = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
        } catch (e) {
            translatedData = {};
        }
    }

    const pendingNodes = [];
    for (const node of allNodes) {
        const existingVal = getNestedValue(translatedData, node.path);
        const sourceVal = node.text;

        if (node.skipTranslate) {
            setNestedValue(translatedData, node.path, existingVal !== undefined ? existingVal : sourceVal);
            continue;
        }

        let isTranslated = false;
        if (existingVal) {
            if (existingVal !== sourceVal) {
                isTranslated = true;
            } else if (!needsTranslation(sourceVal)) {
                isTranslated = true;
            }
        } else if (!needsTranslation(sourceVal)) {
            isTranslated = true;
            setNestedValue(translatedData, node.path, sourceVal);
        }

        if (!isTranslated) {
            pendingNodes.push(node);
        } else {
            setNestedValue(translatedData, node.path, existingVal !== undefined ? existingVal : sourceVal);
        }
    }

    if (pendingNodes.length === 0) {
        console.log(`- ${targetLang} 已经无须再翻译，完全同步。`);
        fs.writeFileSync(outputPath, JSON.stringify(translatedData, null, 2));
        return;
    }

    console.log(`- 发现 ${pendingNodes.length} 条需要翻译的文本，开始并发翻译...`);

    for (let i = 0; i < pendingNodes.length; i += BATCH_SIZE) {
        const chunk = pendingNodes.slice(i, i + BATCH_SIZE);
        console.log(`  -> 正在飞速翻译第 ${i + 1} 到 ${i + chunk.length} 条数据...`);

        const promises = chunk.map(async (node) => {
            let retryCount = 0;
            let finalVal = node.text;

            while (retryCount < 3) {
                try {
                    const { processedText, placeholders } = protectPlaceholders(node.text);
                    const rawTranslation = await translateSingleGTX(processedText, targetLang);
                    finalVal = restorePlaceholders(rawTranslation, placeholders);
                    break;
                } catch (err) {
                    retryCount++;
                    if (retryCount >= 3) {
                        console.error(`      [错误] 节点 [${node.path.join('.')}] 翻译失败:`, err.message);
                    }
                    await new Promise(res => setTimeout(res, 500));
                }
            }
            return { node, result: finalVal };
        });

        const results = await Promise.all(promises);

        for (const { node, result } of results) {
            setNestedValue(translatedData, node.path, result);
        }

        fs.writeFileSync(outputPath, JSON.stringify(translatedData, null, 2));
    }

    console.log(`语言 ${targetLang} 首批翻译成功完成。文件输出于 ${outputPath}`);
}

module.exports = {
    runGoogleTranslate
};
