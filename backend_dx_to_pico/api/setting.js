const express = require("express");
const router = express.Router();
const schedule = require("node-schedule");
const dbms = require("../instance/mc_instance");
const moment = require("moment");

const getSetting = async () => {
    try {
        const response = await dbms.query(
            `
                SELECT DISTINCT
                    UPPER([process]) AS [process]
                    ,UPPER(RIGHT([mc_no], 1)) AS [line_name]
                    ,UPPER([mc_no]) AS [machine_name]
                    ,1 AS [machine_order]
                    ,'07:00:00' AS [shift1_start_time]
                    ,1 AS [count_factor]
                    ,0 AS [target_cycle_time]
                FROM [nat_mc_gd_ir].[dbo].[DATA_PRODUCTION_GD]
                ORDER BY [machine_name]
            `
        );
        if (response[1] > 0) {
            const mcData = response[0];

            for (let i = 0; i < mcData.length; i++) {
                const checkDataSql = await dbms.query(
                    `
                        SELECT
                            [Process]
                            ,[line_name]
                            ,[machine_name]
                            ,[machine_order]
                            ,[shift1_start_time]
                            ,[count_factor]
                            ,[target_cycle_time_ms]
                        FROM [NAT_DX_TO_PICO].[dbo].[GD2ND_SETTING]
                        WHERE
                            [machine_name] = '${mcData[i].machine_name}'
                    `
                );
                if (checkDataSql[1] > 0) {
                    await dbms.query(
                        `
                            DELETE [NAT_DX_TO_PICO].[dbo].[GD2ND_SETTING]
                            WHERE
                                [machine_name] = '${mcData[i].machine_name}'
                        `
                    );
                    await dbms.query(
                        `
                            INSERT INTO [NAT_DX_TO_PICO].[dbo].[GD2ND_SETTING]
                            (
                                [Process]
                                ,[line_name]
                                ,[machine_name]
                                ,[machine_order]
                                ,[shift1_start_time]
                                ,[count_factor]
                                ,[target_cycle_time_ms]
                                ,[registered_at]
                            )
                            VALUES
                            (
                                '${mcData[i].process}'
                                ,'${mcData[i].line_name}'
                                ,'${mcData[i].machine_name}'
                                ,${mcData[i].machine_order}
                                ,'${mcData[i].shift1_start_time}'
                                ,${mcData[i].count_factor}
                                ,${mcData[i].target_cycle_time}
                                ,'${moment().format('YYYY-MM-DD HH:mm:ss')}'
                            )
                        `
                    );
                } else {
                    await dbms.query(
                        `
                            INSERT INTO [NAT_DX_TO_PICO].[dbo].[GD2ND_SETTING]
                            (
                                [Process]
                                ,[line_name]
                                ,[machine_name]
                                ,[machine_order]
                                ,[shift1_start_time]
                                ,[count_factor]
                                ,[target_cycle_time_ms]
                                ,[registered_at]
                            )
                            VALUES
                            (
                                '${mcData[i].process}'
                                ,'${mcData[i].line_name}'
                                ,'${mcData[i].machine_name}'
                                ,${mcData[i].machine_order}
                                ,'${mcData[i].shift1_start_time}'
                                ,${mcData[i].count_factor}
                                ,${mcData[i].target_cycle_time}
                                ,'${moment().format('YYYY-MM-DD HH:mm:ss')}'
                            )
                        `
                    );
                }
            }

            return mcData;
        } else {
            return {
                success: false,
                message: "Can't update data",
                error: error.message,
            };
        }
    } catch (error) {
        console.error(error);
        return {
            success: false,
            message: "Can't update data",
            error: error.message,
        };
    }
};


router.get("/getSetting", async (req, res) => {
    let dataSetting = await getSetting();

    res.json({
        success: true,
        message: "Update database summary finish",
        dataSetting,
    });
});


//                              ┌───────────── นาที (0)
//                              │ ┌─────────── ชั่วโมง (7 => 07:00)
//                              │ │ ┌───────── วันของเดือน (* => ทุกวัน)
//                              │ │ │ ┌─────── เดือน (* => ทุกเดือน)
//                              │ │ │ │ ┌───── วันของสัปดาห์ (* => ทุกวันในสัปดาห์)
let job = schedule.scheduleJob("0 7 * * *", async () => {
    let dataSetting = await getSetting();
    console.log("Running task at:", moment().format("YYYY-MM-DD HH:mm:ss"));
    console.log(dataSetting)
});

module.exports = router;
