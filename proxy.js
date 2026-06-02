import child_process from "node:child_process";

const originalFork = child_process.fork;

process.on('message', (msg) => {
    if (msg.type === "SPAWN_SUB_WORKER") {
        const { fileName } = msg.payload;
        
        const subChild = originalFork.apply(child_process, ['./proxy.js', [fileName], {
            env: { ...process.env, THORCHEST_MASTER_PID: process.env.THORCHEST_MASTER_PID }
        }]);

        if (process.send) {
            process.send({
                type: "NEW_SUB_WORKER",
                payload: {
                    pid: subChild.pid,
                    ppid: process.pid,
                    fileName: fileName,
                }
            });
        }
    }
});

process.on('SIGCHLD', () => {
    // Este evento é emitido quando um processo filho termina
    process.send({
        type: "WORKER_EXITED",
        payload: {
            pid: process.pid,
        }
    });
})

child_process.fork = function (modulePath, args, options) {
    const child = originalFork.apply(this, [modulePath, args, options]);

    return child;
};

const userFile = process.argv[2];
if (userFile) {
    console.log(`🚀 ~ Rodando Worker: ${userFile}`);
    import(userFile).catch(err => {
        console.error(`❌ Erro ao importar worker ${userFile}:`, err);
    });
}