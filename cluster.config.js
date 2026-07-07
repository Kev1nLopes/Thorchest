const clusterConfig = {
  maxProcesses: 8,
  maxChildrenPerProcess: 2,
  maxMemoryPerProcess: 512,
  webhookUrl: "https://webhook.site/44f0009d-fd09-4f6b-a9c3-1ed1f1882e91",
  notifyOnProcessLimit: true,
  notifyOnProcessExit: true,
  killOnMemoryLimit: true,
};

export default clusterConfig;