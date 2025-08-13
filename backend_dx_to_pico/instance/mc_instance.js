const Sequelize = require("sequelize");

const dbms = new Sequelize({
    dialect: 'mssql',
    host: "10.128.16.207",
    username: "sa",
    password: "Nhtsa@admin",
    database: "NAT_DX_TO_PICO",
    dialectOptions: {
        options: {
            instanceName: "",
        }
    }
});

(async () => {
    try {
        await dbms.authenticate();
        console.log("Database connection has been established successfully.");
    } catch (error) {
        console.error("Unable to connect to the database:", error);
    }
})();

module.exports = dbms;
