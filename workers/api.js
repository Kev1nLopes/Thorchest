console.log("keivn lindo")

const count = 0;

for (let i = 0; i < 1000000000; i++) {
  count += i;
}
console.log(count);

setInterval(() => {
  // Não faz nada, apenas mantém o Event Loop ocupado
}, 10000);