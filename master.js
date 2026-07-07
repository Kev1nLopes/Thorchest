import { fork } from "node:child_process";
import prompts from "prompts";
import chalk from "chalk";
import fs from "node:fs";
import readline from "node:readline";
import { EventEmitter } from "node:events";
import { channel } from "node:diagnostics_channel";
import clusterConfig from "./cluster.config.js";
import pidusage from "pidusage";

export class ThorchestMaster extends EventEmitter {
  constructor(ConnectionType) {
    super();
    this.workers = new Map();
    this.setupCLI();

    this.on("notify", (payload) => this.processNotification(payload));
  }

  setupCLI() {
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);

    process.stdin.on("keypress", (str, key) => this.handleKeypress(str, key));
    this.renderMenu();
  }

  async startTCPServer() {
    const net = await import("node:net");
    console.log(net);
    const server = net.createServer((socket) => {
      console.log("Client connected");
      socket.on("end", () => {
        console.log("Client disconnected");
      });

      socket.on("data", (data) => {
        console.log(`Received data: ${data}`);
        const message = data.toString().trim();
        this.handleCommand(message, "TCP-remote");
        // Here you can implement logic to distribute tasks to workers based on the received data
      });
    });
    server.listen(8080, () => {
      console.log("TCP server listening on port 8080");
    });
  }

  async startHTTPServer() {
    const http = await import("node:http");
    const server = http.createServer((req, res) => {
      console.log(`Received HTTP request: ${req.url}`);
      this.handleCommand(req.url, "HTTP-remote");
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Command received\n");
    });
    server.listen(8080, () => {
      console.log("HTTP server listening on port 8080");
    });
  }

  async startUDPServer() {
    const dgram = await import("node:dgram");
    const server = dgram.createSocket("udp4");

    server.on("message", (msg, rinfo) => {
      console.log(
        `Received UDP message: ${msg} from ${rinfo.address}:${rinfo.port}`,
      );
      const message = msg.toString().trim();
      this.handleCommand(message, "UDP-remote");
      // Here you can implement logic to distribute tasks to workers based on the received data
    });

    server.bind(8080, () => {
      console.log("UDP server listening on port 8080");
    });
  }

  renderMenu(Worker, notificationMessage) {
    console.clear();
    console.log(chalk.bold.blue("🚀 THORCHEST ORQUESTRADOR ATIVO\n"));

    console.log("-----------------------");
    console.log(chalk.yellow("0") + " - Redesenhar Menu");
    console.log(chalk.yellow("1") + " - Create a new Worker");
    console.log(chalk.yellow("2") + " - Listar workers filhos");
    console.log(chalk.yellow("3") + " - Notificações");
    console.log(chalk.yellow("4") + " - Visualizar Árvore de Processos");
    console.log("-----------------------");
    console.log(chalk.dim("Pressione Ctrl+C para sair."));
  }

  processNotification(payload) {
    fetch(clusterConfig.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: payload }),
    }).catch((err) =>
      console.error(chalk.red(`Erro ao enviar notificação: ${err}`)),
    );

    // Aqui você pode implementar lógica para lidar com notificações, como enviar para um webhook ou logar em um arquivo
  }

  notify(message, level = "info") {
    const payload = {
      timestamp: new Date().toISOString(),
      message,
      level,
    };
    let levelLogHelper = {
      success: chalk.green,
      error: chalk.red,
      info: chalk.blue,
    };

    console.log(levelLogHelper[level](`\n🔔 ${payload.message}`));
    this.emit("notify", payload);
  }

  toggleRawMode(enable) {
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(enable);
      if (enable) process.stdin.resume();
      else process.stdin.pause();
    }
  }

  async handleKeypress(str, key) {
    if (key.ctrl && key.name === "c") process.exit();

    if (key.name === "1") {
      // Bloqueia o teclado para o Prompt
      this.toggleRawMode(false);

      const response = await prompts({
        type: "text",
        name: "fileName",
        message: "Nome do arquivo em ./workers (ex: api.js):",
      });

      if (response.fileName) {
        const path = `./workers/${response.fileName}`;
        if (fs.existsSync(path)) {
          this.createWorker(path);
        } else {
          console.log(chalk.red("\n❌ Arquivo não encontrado."));
        }
      }

      // Espera um pouco para o usuário ver o feedback e volta ao menu
      setTimeout(() => {
        this.toggleRawMode(true);
        this.renderMenu();
      }, 2000);
    }

    if (key.name === "2") {
      this.listWorkers(process.pid);
    }

    if (key.name === "4") {
      this.renderTree();
    }
    // Atalho rápido para limpar a tela
    if (key.name === "0") return this.renderMenu();
  }

  handleCommand(cmd, source) {
    console.log(`Received command: ${cmd} from ${source}`);

    if (cmd == "list") {
      console.log(`Workers: ${this.workers.size}`);
    }

    if (cmd.startsWith("spawn")) {
      this.createWorker();
    }
  }

  createWorker(fileName) {
    const child = fork("./proxy.js", [fileName], {
      silent: true, // Cria stdin, stdout e stderr para o processo filho, isolado do pai
      env: { THORCHEST_MASTER_PID: process.pid },
    });

    const workerData = {
      instance: child,
      pid: child.pid,
      ppid: process.pid,
      file: fileName,
      children: [],
      uptime: Date.now(),
      logs: [],
    };

    const workerKey = child.pid;

    child.stdout.on("data", (data) => {
      const line = data.toString();
      workerData.logs.push({ type: "stdout", line, time: Date.now() });
      if (workerData.logs.length > 100) workerData.logs.shift();
      process.stdout.write(chalk.cyan(`[Worker ${child.pid}] `) + line);
    });

    this.workers.set(workerKey, workerData);

    this.notify(`Worker ${workerKey} criado com sucesso!`, "success");

    const memoryMonitor = setInterval(async () => {
      try {
        const stats = await pidusage(child.pid);
        const memoryMB = stats.memory / 1024 / 1024;

        workerData.memoryUsage = memoryMB;
        if (memoryMB > clusterConfig.maxMemoryPerProcess) {
          this.notify(
            `⚠️ Worker ${workerKey} excedeu o limite de memória: ${memoryMB.toFixed(1)}MB / ${clusterConfig.maxMemoryPerProcess}MB`,
            "error",
          );

          if (clusterConfig.killOnMemoryLimit) {
            child.kill();
          }
        }
      } catch (err) {
        // Processo já morreu, limpa o intervalo
        clearInterval(memoryMonitor);
      }
    }, 1000);

    child.on("message", (msg) => {
      console.log("🚀 ~ ThorchestMaster ~ createWorker ~ msg:", msg);
      if (msg.type === "NEW_SUB_WORKER") {
        const { pid, ppid, fileName } = msg.payload;
        console.log("🚀 ~ ThorchestMaster ~ createWorker ~ msg:", msg);

        // Evita registrar o mesmo processo duas vezes
        const alreadyExists = [...this.workers.values()].some(
          (w) => w.pid === pid,
        );
        if (alreadyExists) return;

        // Registrar o neto no Map global
        this.workers.get(ppid).children.push(pid);
        this.workers.set(pid, {
          pid,
          ppid,
          file: fileName,
          children: [],
          uptime: Date.now(),
        });

        this.notify(`Novo Sub-Worker Detectado: ${pid} (Pai: ${ppid})`, "info");
      }
    });

    child.on("exit", (code) => {
      if (clustterConfig.notifyOnProcessExit) {
        this.notify(`Worker ${workerKey} saiu com código ${code}`, "error");
      }
      console.log(
        chalk.red(`\n❌ Worker ${workerKey} saiu com código ${code}`),
      );
      this.workers.delete(workerKey);
    });
  }

  spawnSubParent(parentWorkerKey, fileName) {
    const parentWorker = this.workers.get(parentWorkerKey);
    if (!parentWorker) {
      console.log(
        chalk.red(`Parent worker ${parentWorkerKey} não encontrado!`),
      );
      return;
    }
    if (parentWorker.children.length >= clusterConfig.maxChildrenPerProcess) {
      const message = `⚠️ Worker ${parentWorkerKey} atingiu o limite máximo de filhos (${clusterConfig.maxChildrenPerProcess})`;
      if (clusterConfig.notifyOnProcessLimit) {
        this.notify(message, "error");
      }
      console.log(chalk.red(`\n${message}`));
      setTimeout(() => this.renderMenu(), 2500);
    }
    parentWorker.instance.send({
      type: "SPAWN_SUB_WORKER",
      payload: { fileName },
    });
  }

  async listWorkers(parentPid) {
    console.log(chalk.cyan(`\n--- Workers Ativos (${this.workers.size}) ---`));
    [...this.workers.values()]
      .filter((data) => data.ppid === parentPid)
      .forEach((data, key) => {
        console.log(
          `${chalk.bold(key)} | Arquivo: ${data.file} | Status: Online`,
        );
      });

    const selectedWorker = await prompts({
      type: "select",
      name: "workerKey",
      message: "Selecione o worker para ver detalhes ou ações:",
      choices: [...this.workers.keys()]
        .filter((key) => this.workers.get(key).ppid === parentPid)
        .map((key) => ({
          title: key + " - " + this.workers.get(key).file,
          value: key,
        })),
    });
    if (selectedWorker.workerKey) {
      this.showWorkerDetails(selectedWorker.workerKey);
    } else {
      console.log(chalk.red("\n❌ Worker não encontrado."));
      setTimeout(() => this.renderMenu(), 2000);
    }
  }

  renderTree() {
    console.clear();
    console.log(chalk.bold.blue("🌳 Árvore de Processos\n"));

    const printNode = (pid, depth = 0, isLast = true, prefix = "") => {
      const worker = this.workers.get(pid);
      if (!worker) return;

      const connector = depth === 0 ? "" : isLast ? "└── " : "├── ";
      const uptime = Math.floor((Date.now() - worker.uptime) / 1000);

      const line = `${prefix}${connector}${chalk.yellow(`[${pid}]`)} ${chalk.cyan(worker.file)} ${chalk.dim(`↑${uptime}s`)}`;
      console.log(line);

      const childPrefix =
        depth === 0 ? "" : prefix + (isLast ? "    " : "│   ");

      worker.children.forEach((childPid, index) => {
        const isLastChild = index === worker.children.length - 1;
        printNode(childPid, depth + 1, isLastChild, childPrefix);
      });
    };

    // Pega só os workers raiz (filhos diretos do master)
    const rootWorkers = [...this.workers.values()].filter(
      (w) => w.ppid === process.pid,
    );

    // Nó do master
    console.log(
      `${chalk.bold.green(`[${process.pid}]`)} ${chalk.bold("MASTER")}`,
    );

    rootWorkers.forEach((worker, index) => {
      const isLast = index === rootWorkers.length - 1;
      printNode(worker.pid, 1, isLast, "");
    });

    console.log(chalk.dim("\nPressione qualquer tecla para voltar..."));
    process.stdin.once("data", () => {
      this.toggleRawMode(true);
      this.renderMenu();
    });
  }
  async showWorkerDetails(workerKey) {
    const worker = this.workers.get(workerKey);
    if (!worker) {
      console.log(chalk.red("\n❌ Worker não encontrado."));
      setTimeout(() => this.renderMenu(), 2000);
      return;
    }

    console.clear();
    console.log(chalk.bold.blue(`🚀 Detalhes do Worker ${workerKey}\n`));
    console.log(`PID: ${worker.pid}`);
    console.log(`PPID: ${worker.ppid}`);
    console.log(`Arquivo: ${worker.file}`);
    console.log(`Uptime: ${Math.floor((Date.now() - worker.uptime) / 1000)}s`);
    console.log(`Memória: ${worker.memoryUsage ? worker.memoryUsage.toFixed(2) : "N/A"} MB`);
    console.log(`Sub-workers: ${worker.children.length}`);

    if (worker.children.length > 0) {
      console.log(chalk.yellow("\nSub-workers:"));
      worker.children.forEach((childKey) => {
        const child = this.workers.get(childKey);
        if (child) {
          console.log(`  - PID: ${child.pid} | Arquivo: ${child.file}`);
        }
      });
    }

    const action = await prompts({
      type: "select",
      name: "action",
      message: "\n\nSelecione uma ação:",
      choices: [
        { title: "Voltar ao menu", value: "back" },
        {
          title: `Criar Sub-Worker ${worker.children.length == clusterConfig.maxChildrenPerProcess ? "- Você atingiu o limite de processos filhos!" : ""}`,
          value: "spawn_sub",
        },
        { title: "Finalizar Worker", value: "kill" },
        {
          title: `Listar Sub-workers(${worker.children.length})`,
          value: "list_sub",
        },
        { title: "Ver logs ao vivo", value: "logs" },
      ],
    });

    if (action.action === "back") {
      this.toggleRawMode(true);
      this.renderMenu();
      return;
    }

    if (action.action === "spawn_sub") {
      if (worker.children.length == clusterConfig.maxChildrenPerProcess) {
        this.notify(
          `⚠️ Worker ${workerKey} atingiu o limite máximo de filhos (${clusterConfig.maxChildrenPerProcess})`,
          "error",
        );
        console.log(
          chalk.red(
            `\n⚠️ Worker ${workerKey} atingiu o limite máximo de filhos (${clusterConfig.maxChildrenPerProcess})`,
          ),
        );
        setTimeout(() => this.renderMenu(), 2500);
        return;
      }

      const subFileResponse = await prompts({
        type: "text",
        name: "subFileName",
        message: "Nome do arquivo para o Sub-Worker (ex: api.js):",
      });

      if (subFileResponse.subFileName) {
        const subFilePath = `./workers/${subFileResponse.subFileName}`;
        if (fs.existsSync(subFilePath)) {
          this.spawnSubParent(workerKey, subFilePath);
          console.log(chalk.green("\n✅ Sub-Worker criado com sucesso!"));
        } else {
          console.log(
            chalk.red("\n❌ Arquivo não encontrado para Sub-Worker."),
          );
        }
      }
    }

    if (action.action === "logs") {
      console.clear();
      console.log(chalk.bold.blue(`🚀 Logs do Worker ${workerKey}\n`));
      worker.logs.forEach((log) => {
        const logTime = new Date(log.time).toLocaleTimeString();
        const logLine = `[${logTime}] ${log.line}`;
        console.log(chalk.cyan(logLine));
      });
      console.log(chalk.dim("\nPressione qualquer tecla para voltar..."));
      process.stdin.once("data", () => {
        this.showWorkerDetails(workerKey);
      });
      return;
    }

    if (action.action === "kill") {
      const confirm = await prompts({
        type: "confirm",
        name: "confirmKill",
        message: `Tem certeza que deseja finalizar o Worker ${workerKey} e seus ${worker.children.length} sub-workers()?`,
        initial: false,
      });

      if (!confirm.confirmKill) {
        return this.showWorkerDetails(workerKey);
      }
      worker.instance.kill(); // Talvez tenha q criar esse metodo no proxy para matar os filhos também, ou usar um pacote tipo tree-kill
      console.log(chalk.green("\n✅ Worker finalizado com sucesso!"));
    }

    if (action.action === "list_sub") {
      if (worker.children.length === 0) {
        console.log(chalk.yellow("\nEste worker não possui sub-workers."));
        setTimeout(() => this.renderMenu(), 2000);
      } else {
        return this.listWorkers(worker.pid);
      }
    }

    this.toggleRawMode(true);
    this.renderMenu();
  }
}
