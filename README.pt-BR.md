<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.png">
  <img alt="rampa — verificação de acessibilidade além da sintaxe. O contorno tracejado de uma escada com uma rampa por cima." src="docs/media/banner-light.png" width="760">
</picture>

**[Começar](#começar)** · **[O que verifica](#o-que-verifica)** · **[Uso](#uso-no-dia-a-dia)** · **[Avaliação](#avaliação)** · **[Documentação (em inglês)](docs/)** · **[English](README.md)**

</div>

**O Rampa é um verificador de acessibilidade WCAG de código aberto para a linha de comando.** Ele roda o [axe-core](https://github.com/dequelabs/axe-core) e depois pergunta a um modelo de linguagem o que as regras não sabem decidir: se o texto alternativo descreve a imagem, se o título identifica a página, se o link diz para onde leva. Um achado só fica quando o elemento citado existe e o trecho citado está nele.

Numa execução gravada na página de loja em [`examples/store`](examples/store/before.html), o axe-core aponta 1 falha, um logo sem `alt`. O Rampa aponta essa e mais 8, como esta:

```text
WCAG 1.1.1 (A) — Conteúdo não textual
  ✗ html > body > main > div > figure:nth-of-type(2) > img
    O texto alternativo "Ceramic coffee mug" descreve algo que a imagem não mostra.
    Evidência: "Ceramic coffee mug"
    Patch:
      - <img src="umbrella.svg" alt="Ceramic coffee mug">
      + <img src="umbrella.svg" alt="Pink umbrella in the rain">
```

Veja o relatório inteiro agora, sem configurar modelo, navegador ou chave. O comando repete uma execução gravada:

```sh
npx rampa-cli demo --locale pt-BR
```

Essa página foi feita para mostrar a diferença. As medições em páginas reais, e o que o Rampa deixa passar, estão em [Avaliação](#avaliação).

> [!IMPORTANT]
> O Rampa nunca diz que uma página é acessível. Ele informa o que foi verificado e o que não foi. Nenhuma ferramenta automática substitui auditoria manual nem teste com pessoas com deficiência.

## Começar

```sh
npm install --global rampa-cli
ollama pull gemma4:12b
rampa check https://example.com --locale pt-BR
```

Você precisa do Node.js 22.12+, do Chrome ou do Edge (ou `npx playwright-core install chromium`) e de um modelo. O de cima é local e grátis: roda no [Ollama](https://ollama.com), com um download de 8 GB e cerca de 9 GB de memória de GPU em uso. O `rampa doctor` confere tudo isso e diz o que falta.

**Com um modelo hospedado,** ponha a chave no ambiente ou num arquivo `.env` na pasta de trabalho, nunca no arquivo de configuração:

```sh
export OPENAI_API_KEY=...
rampa check https://example.com --model openai:gpt-6-luna --locale pt-BR
```

**Sem modelo,** `rampa check <url> --no-llm` roda o axe-core e as regras próprias do Rampa.

Para não repetir `--locale pt-BR`, defina `RAMPA_LOCALE=pt-BR` ou `locale` na configuração.

## O que verifica

Cada relatório dá um status a cada um dos 55 critérios A e AA da WCAG 2.2: com falhas, precisa de revisão, nenhuma falha encontrada, sem conteúdo aplicável ou não verificado. Nunca "aprovado".

O modelo julga oito critérios por padrão:

| Critério | O Rampa julga se | Um exemplo que o axe-core aprova |
| --- | --- | --- |
| 1.1.1 Conteúdo não textual | a alternativa cumpre o papel da imagem | `alt="img-1"` na foto de um cachorro |
| 1.3.5 Identificar o propósito de entrada | um campo com dados da pessoa declara para que serve | um campo de e-mail sem `autocomplete` |
| 2.4.2 Página com título | o título descreve a página | `<title>Untitled document</title>` |
| 2.4.4 Finalidade do link (em contexto) | texto, contexto e destino dizem para onde o link leva | um "Clique aqui" sozinho |
| 2.4.6 Cabeçalhos e rótulos | o título descreve o conteúdo e o rótulo diz o que preencher | "Seção 2" em cima das avaliações |
| 3.1.1 Idioma da página | o `lang` é o idioma principal da página | `lang="en"` numa página em português |
| 3.1.2 Idioma de partes | cada trecho está no idioma que declara | uma avaliação em holandês marcada `lang="es"` |
| 3.3.2 Rótulos ou instruções | o nome do campo é visível e o formato exigido é explicado | um campo nomeado só por `aria-label` |

O critério 1.4.5 e outros módulos rodam a pedido. As regras próprias, as sondas que interagem com a página e os critérios de site são experimentais: ficam abaixo do limiar padrão e não reprovam o build. Os detalhes estão em [docs/criteria.md](docs/criteria.md) e [docs/rules.md](docs/rules.md).

## Uso no dia a dia

```sh
rampa check https://example.com                     # uma página no ar
rampa check ./dist                                  # todos os .html de uma pasta
rampa check page.html --fast                        # o ajuste para CI e pre-commit
rampa check page.html --html r.html --sarif r.sarif # mais formatos na mesma execução
rampa check https://example.com --crawl --max-pages 20    # um site inteiro
```

Códigos de saída: `0` sem falha confirmada, `1` com falha confirmada, `2` a execução não conseguiu verificar.

O Rampa também roda no [GitHub Actions](docs/github-action.md), no [Playwright](docs/playwright.md), no [Storybook](docs/storybook.md), em [pre-commit](docs/pre-commit.md) e com agentes de código por [MCP](docs/mcp.md). Todos os comandos e opções estão em [docs/cli.md](docs/cli.md).

## Avaliação

Os prompts foram ajustados em páginas pequenas de teste, então o que conta são as páginas reais. Os rótulos abaixo são julgamentos de dois agentes Claude da mesma família de modelos, sem nenhuma pessoa.

- **Precisão em páginas não vistas: 0,94.** No nono estudo pré-registrado, com a versão 0.1.3 publicada e o Gemma 4 12B em 36 páginas de teste, 33 dos 35 achados decididos eram falhas reais (Wilson 95% 0,81–0,98). A amostra é pequena, e o limite inferior fica pouco acima dos 0,80 exigidos pela regra fixada antes.
- **O que deixa passar: cerca de duas falhas em três.** Em 6 páginas auditadas por agentes Claude que não viram a saída dele, o Rampa apontou 37 de 110 falhas (0,34).

O método, os limites e os outros estudos estão em [docs/evaluation.md](docs/evaluation.md). A comparação com outros cinco verificadores está em [docs/benchmark.md](docs/benchmark.md).

## Privacidade

Com o Ollama ou o LM Studio, nada sai da sua máquina. Não há telemetria. Com um modelo hospedado, os trechos e as imagens julgados vão para o provedor escolhido.

## Licença

[MIT](LICENSE). O material de terceiros está listado no [README em inglês](README.md#license).
