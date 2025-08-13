const express = require("express");
const app = express();
const bodyParser = require("body-parser");
const cors = require("cors");

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));
app.use(cors());

app.use("/daily_report", require("./api/daily_report"));
app.use("/daily_status_report", require("./api/daily_status_report"));
app.use("/setting", require("./api/setting"));

app.listen(5000, () => {
    console.log("Server is running on port 5000");
});