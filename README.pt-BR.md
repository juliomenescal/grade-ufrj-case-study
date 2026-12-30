# Grade UFRJ

**Planejamento acadêmico e acompanhamento da graduação com base em grafos.**

[![CI](https://github.com/juliomenescal/grade-ufrj-case-study/actions/workflows/ci.yml/badge.svg)](https://github.com/juliomenescal/grade-ufrj-case-study/actions/workflows/ci.yml)

Um sistema interativo de planejamento acadêmico com modelagem do currículo em grafo, análise de pré-requisitos, estimativa do caminho crítico, acompanhamento do progresso e funcionamento offline.

[Demonstração](https://grade-ufrj-public-demo.vercel.app) · [Estudo de caso (em inglês)](docs/case-study.md) · [Arquitetura (em inglês)](docs/architecture.md) · [Vídeo (MP4)](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4) · [Read in English](README.md)

### [Demonstração interativa](https://grade-ufrj-public-demo.vercel.app)

Abra e comece a planejar: sem cadastro, com um estudante fictício já preenchido e alterações que ficam só no seu navegador.

![Grade UFRJ no computador e no celular: grade curricular com pré-requisitos destacados e progresso acadêmico](docs/media/professional/hero-github@2x.png)

*Telas reais do aplicativo. Todos os dados de estudante neste repositório são fictícios.*

| | |
|---|---|
| **Problema** | Exigências da graduação espalhadas em documentos que não respondem a perguntas de planejamento |
| **Abordagem** | Modelar o currículo como um grafo de dependências e calcular sobre ele |
| **Escala** | 203 disciplinas modeladas, 46 delas conectadas no grafo obrigatório |
| **Verificação** | Caminho crítico comparado com uma simulação independente em 300 cenários sorteados; 486 testes de domínio e banco, 354 testes de navegador |
| **Situação** | Em uso real pelo autor; este repositório é a edição pública e autossuficiente |

> Projeto estudantil independente, não é um produto oficial da UFRJ. A interface está em português, a língua do currículo que ela representa.

## Motivação

Planejar minha graduação na Universidade Federal do Rio de Janeiro (UFRJ) exigia cruzar o histórico, o Boletim de Orientação Acadêmica (BOA), um fluxograma estático e várias exigências separadas: disciplinas obrigatórias, três tipos de eletivas e atividades complementares.

Cada documento respondia a uma parte de *onde estou?* Nenhum respondia *o que devo cursar agora?* ou *qual disciplina está de fato atrasando minha formatura?* Idealizei o Grade UFRJ para reunir essas informações e transformá-las em algo com que eu pudesse planejar.

## Vídeo demonstrativo

[![Assista à demonstração: Grade UFRJ no computador e no celular](docs/media/professional/video-thumbnail.png)](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4)

[Assista ou baixe o vídeo](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4) (MP4, 90 segundos, 13,3 MB, sem som). Interações reais com a versão de produção e o estudante fictício: dependências, zoom, planejamento, uma reprovação simulada em Sistemas Lineares I que leva o caminho crítico de 4 para 5 períodos, eletivas, atividades, coeficiente de rendimento, temas e celular.

## Experimente

**No navegador:** [grade-ufrj-public-demo.vercel.app](https://grade-ufrj-public-demo.vercel.app). A demonstração é gerada a partir deste repositório, sem conta, sem servidor de dados e sem requisições externas durante o uso.

**No seu computador:**

```bash
npm ci
npm run dev        # http://localhost:5183
```

O aplicativo abre com um estudante fictício no 6º de 10 períodos, com CR 7,9 calculado a partir de 32 resultados com nota. (O *CR*, ou *CRA*, é a média ponderada pelos créditos, em uma escala de **0 a 10**.) Um roteiro de um minuto:

1. **Minha Grade:** passe o cursor sobre `EEL350` (Sistemas Lineares I), ou toque nela no celular, para ver do que ela depende e o que libera.
2. **Planejamento:** o cartão do caminho crítico mostra um mínimo de 4 períodos, supondo aprovação nas disciplinas atuais. É exatamente o que resta até a meta.
3. No simulador de cenários, marque `EEL350` como reprovada. O mínimo passa a 5 e a meta fica **incompatível**. Escolha 11 períodos, e ela volta a caber.
4. **Configurações:** *Recomeçar* restaura o estudante original (digite `RESTAURAR` para confirmar).

![Prévia animada: as dependências se destacam, uma reprovação simulada leva o mínimo de 4 para 5 períodos e o tema muda](docs/media/video/grade-ufrj-preview.webp)

As alterações ficam no seu navegador. Para executar localmente a versão instalável e offline, use o build de produção: `npm run build` e depois `npm run preview`. Para abrir em um celular na mesma rede, use `npm run dev -- --host`.

## Principais recursos

| Área | O que faz |
|---|---|
| Grade interativa | 46 disciplinas obrigatórias, setas de dependência, zoom automático e por pinça |
| Planejamento | Plano por período, avisos de carga, motivos de bloqueio e sugestões |
| Simulação | Reprovações, metas e disciplinas adiadas, sem alterar os dados salvos |
| Eletivas | 157 eletivas catalogadas, três categorias, limites de crédito e regras de excedente |
| Progresso | Créditos, horas, histórico do CR e exigências por categoria |
| Atividades | Horas complementares, separando as concluídas das reconhecidas oficialmente |

| Planejamento | Eletivas |
|---|---|
| ![Página de planejamento](docs/media/screenshots/desktop-planning-dark.png) | ![Página de eletivas](docs/media/screenshots/desktop-electives-dark.png) |

| Progresso | Atividades complementares |
|---|---|
| ![Página de progresso com histórico do CR](docs/media/screenshots/desktop-progress-light.png) | ![Página de atividades](docs/media/screenshots/desktop-activities-light.png) |

## Grafo do currículo

As disciplinas obrigatórias são vértices de um grafo dirigido acíclico. Um **pré-requisito** precisa ser concluído em um período anterior (peso 1). Um **correquisito** pode ser cursado no mesmo período (peso 0).

![Trecho do grafo do currículo, com a cadeia pendente mais longa em destaque](docs/media/professional/curriculum-graph@2x.png)

O grafo completo tem 46 vértices, 39 pré-requisitos e 1 correquisito. Partindo de um histórico vazio, a cadeia mais longa ocupa 7 períodos.

## Estimativa do caminho crítico

*Dados os pré-requisitos conhecidos, qual é o menor número de períodos que ainda falta?* A resposta é um limite inferior teórico, não uma previsão de formatura.

Para cada disciplina pendente *v*, *s(v)* é o número de períodos que precisam terminar antes que ela possa começar:

$$s(v)=\max\Big(0,\ \max_{u \in pre(v),\ u\ pendente}(s(u)+1),\ \max_{u \in co(v)} s(u)\Big) \qquad T=\max_{v\ pendente}(s(v)+1)$$

```mermaid
flowchart LR
  A["Histórico do<br/>estudante"] --> B["Retira as<br/>concluídas"] --> C["Ordem<br/>topológica (Kahn)"] --> D["Passe direto:<br/>período mais cedo"] --> E["Passe reverso:<br/>cadeia mais longa"] --> F["Disciplinas críticas<br/>e mínimo T"]
```

![Supondo aprovação em Sistemas Lineares I, o mínimo é de 4 períodos; com reprovação, passa a 5 e a meta deixa de caber nos pré-requisitos conhecidos](docs/media/professional/critical-path@2x.png)

Escolhi **Sistemas Lineares I** como exemplo porque, na minha experiência, ela é o principal gargalo do curso. O grafo mostra por que ela pesa: libera diretamente 5 disciplinas, mais do que qualquer outra obrigatória, e 14 no total. Ela também está na cadeia mais longa do currículo. Entre as seis disciplinas que o estudante da demonstração está cursando, é a única cuja reprovação aumenta o tempo mínimo.

A ordem topológica e os dois passes de programação dinâmica visitam cada disciplina e dependência um número constante de vezes, **O(V + E)**. A rotina completa também lista tudo o que cada disciplina libera, o que a torna **O(V · (V + E))**. Com 46 disciplinas, isso é desprezível. O código está em [`src/domain/graph.ts`](src/domain/graph.ts).

Uma versão inicial contava requisitos já cumpridos e superestimava o tempo restante. O número parecia plausível. O teste atual percorre a graduação período a período, sem usar o algoritmo do grafo, e compara as duas respostas em [300 cenários sorteados](src/domain/graph.test.ts).

Cada resultado depende de uma hipótese declarada: aprovação nas disciplinas atuais ou reprovações específicas no simulador. *T* cobre só as disciplinas obrigatórias e ignora carga, oferta, horários, vagas e eletivas, então o tempo real pode ser maior. Detalhes em [docs/algorithms.md](docs/algorithms.md) (em inglês).

## Arquitetura

![Arquitetura do software: interface, estado, motor acadêmico, persistência local e sincronização opcional](docs/media/professional/architecture@2x.png)

Tudo o que está à esquerda funciona na demonstração. As regras acadêmicas são funções puras em TypeScript, sem dependência da interface, e é isso que permite testá-las em grande escala. Mais em [docs/architecture.md](docs/architecture.md) (em inglês).

## Destaques técnicos

- **Duas respostas independentes para a mesma pergunta.** O algoritmo do caminho crítico e uma simulação precisam concordar.
- **Ações têm contratos.** Cada ação do usuário declara exatamente quais registros pode mudar; qualquer outra mudança é recusada. Os testes injetam defeitos em históricos sorteados para provar que são detectados.
- **Conflitos são uma decisão, não um acidente.** Quando dois aparelhos divergem, o aplicativo mostra a diferença e pergunta.
- **O banco não confia no cliente.** Ele recalcula a diferença e só aceita a gravação se ela corresponder ao que foi declarado.
- **Coeficiente de rendimento exato.** As somas ponderadas usam centésimos inteiros, conforme a regra publicada pela universidade.

## Funcionamento offline

Os dados ficam no navegador. Depois que a **versão de produção** foi aberta uma vez com conexão, o aplicativo abre offline, e o planejamento, a edição e a simulação locais continuam funcionando. O servidor de desenvolvimento não registra o service worker, então não se comporta como a PWA instalada. O service worker abre pelo cache, e uma versão nova só substitui a anterior depois que todos os seus arquivos foram baixados. Veja [docs/reliability.md](docs/reliability.md) (em inglês).

A sincronização vem **desligada** e, quando configurada, exige conexão; alterações feitas offline aguardam no navegador. Para experimentá-la com o seu próprio projeto, veja [docs/cloud-sync.md](docs/cloud-sync.md) (em inglês).

## Experiência de uso

| Escuro | Claro | Celular |
|---|---|---|
| ![Tema escuro](docs/media/screenshots/desktop-grid-dark.png) | ![Tema claro](docs/media/screenshots/desktop-grid-light.png) | <img src="docs/media/screenshots/mobile-grid-dark.png" alt="Grade no celular" width="200"> |

- **Toque não é cursor:** o primeiro toque destaca as dependências, o segundo abre os detalhes.
- **O zoom mantém o lugar:** o ponto sob os dedos fica parado, e um zoom manual nunca é desfeito.
- **Instalável** como PWA, com suporte à área segura do iPhone.
- **Movimento opcional:** a luz do cursor, a elevação dos cartões e o fundo Aurora Wave respeitam a opção *reduzir movimento*.
- Navegação por teclado, controle de foco e setas de dependência com contraste mínimo de 3:1.

## Tecnologia

React 18 · TypeScript (strict) · Vite · Tailwind CSS 4 · PostgreSQL / Supabase · Vitest · PGlite · Playwright

Quatro dependências em produção. Os gráficos, a grade e o service worker foram escritos para este projeto.

## Como executar

Requer Node.js 22 ou mais recente.

| Comando | Finalidade |
|---|---|
| `npm run dev` | Servidor de desenvolvimento com o estudante da demonstração |
| `npm run build` | Verificação de tipos e build de produção |
| `npm run preview` | Serve o build em `http://localhost:4183` |
| `npm test` | Testes de domínio, sincronização e banco |
| `npm run test:e2e` | Testes de navegador (na primeira vez: `npx playwright install chromium`; use `E2E_PORT` se a porta 4273 estiver ocupada) |
| `npm run verify:build` | Build e verificações de PWA, política de segurança e dados |
| `npm run check:public` | Procura segredos e caminhos locais |

## Testes

| Suíte | Resultado | Cobre |
|---|---:|---|
| Domínio, sincronização e banco | **486 de 486** | Regras acadêmicas, contratos, validação, SQL em um PostgreSQL embutido |
| Navegador (Chromium) | **354 aprovados, 1 não aplicável** | Interface, consistência entre páginas, uso offline, atualizações, contas, conflitos e larguras |

Resultados de uma execução local completa no Windows com Node 22, a partir de uma instalação limpa, em 29 de dezembro de 2026. As repetições automáticas estão desligadas: todo teste aprovado passou na primeira tentativa. O caso não aplicável exige WebKit.

Os cenários de nuvem usam um servidor falso; nenhum teste acessa um servidor real. Uma das suítes recalcula o CR, os créditos e as horas do estudante fictício diretamente do arquivo de dados e os compara com todas as páginas. A cobertura de código não é medida.

## Desempenho

| Métrica | Valor | Contexto |
|---|---:|---|
| JavaScript, build da demonstração | 135,98 kB gzip | Este repositório, build de produção |
| CSS | 14,40 kB gzip | Este repositório, build de produção |
| Largest Contentful Paint, primeira visita | 2,184 s | Este repositório, celular emulado |
| Cumulative Layout Shift | 0 | Este repositório, celular emulado |

As duas últimas vêm de uma única execução local, com tela emulada de 390×844 e CPU artificialmente 4× mais lenta. São valores de laboratório, não dados de uso real nem medições em um celular físico.

Uma otimização anterior foi medida na **versão de uso diário**, não neste repositório:

| Tempo de script por passo de zoom (dez. 2026) | Antes | Depois |
|---|---:|---:|
| Computador | 2,8 ms | 0,9 ms |
| Celular emulado, CPU 4× mais lenta | 6,2 ms | 2,0 ms |

O ganho veio de evitar que a grade seja renderizada de novo enquanto muda de escala. O tempo de script caiu; o tempo de quadro no percentil 95, não. `scripts/bench.mjs` e `scripts/perf.mjs` medem o seu próprio build.

## Limitações

- Modela **um único currículo** (Engenharia Eletrônica e de Computação, 2012/1). Outro curso exige novos dados e novo desenho da grade.
- O caminho crítico é um limite inferior sobre dependências conhecidas, não uma garantia de formatura.
- Seis dependências foram lidas do fluxograma e ainda precisam de confirmação; a interface as sinaliza.
- Os pré-requisitos das eletivas não são modelados.
- Com várias abas abertas, uma escolha feita em uma aba desatualizada pode não ser aplicada, sem aviso.
- A sincronização exige um projeto Supabase próprio. Esta edição não inclui os dados, a conta nem a hospedagem do autor.
- Sem certificação formal de acessibilidade ou segurança. Não testado com leitor de tela nem em um aparelho Android físico.
- Projetado para uso pessoal; sem teste de carga.

## Como foi desenvolvido

O Grade UFRJ é idealizado, desenvolvido e mantido por **[Julio Cesar Menescal](https://github.com/juliomenescal)**, estudante de Engenharia Eletrônica e de Computação na UFRJ. Identifiquei o problema, modelei as regras acadêmicas, defini a direção técnica, tomei as decisões de produto e design e avaliei e refinei cada versão no uso diário, no computador e no iPhone.

Assistentes de programação com IA apoiaram a implementação e a revisão do código; os resultados foram conferidos por testes automatizados e uso real.

Este repositório começa com um histórico limpo porque o original está ligado aos meus registros acadêmicos pessoais.

## Direitos autorais e dados

**© 2026 Julio Cesar Menescal. Todos os direitos reservados.**

O código-fonte é público para que possa ser lido e avaliado, como parte de um portfólio profissional. Nenhuma licença é concedida para uso comercial, redistribuição ou obras derivadas além do que permitem os Termos de Serviço do GitHub; portanto, este não é um software de código aberto. Para usar qualquer parte dele, peça antes.

Isso cobre apenas o trabalho do próprio autor:

- **Pacotes de terceiros** mantêm as próprias licenças (React e Supabase JS: MIT; Lucide: ISC; demais em `package-lock.json`).
- **Os dados do currículo** (códigos, nomes, créditos e horas) descrevem um curso da UFRJ e vêm de documentos acadêmicos. Nenhum direito sobre eles é reivindicado.
- **O nome UFRJ e o símbolo da Minerva** pertencem à universidade. Nenhum direito sobre eles é reivindicado ou concedido aqui.

Este é um projeto estudantil independente. Nada aqui implica vínculo, endosso ou autorização oficial da UFRJ.
