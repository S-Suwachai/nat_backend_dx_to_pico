const express = require("express");
const router = express.Router();
const schedule = require("node-schedule");
const dbms = require("../instance/mc_instance");
const moment = require("moment");

const getDailyReport = async (dateQuery) => {
    dateToday = dateQuery;
    dateTomorrow = moment(dateToday).add(1, "days").format("YYYY-MM-DD");

    try {
        const response = await dbms.query(
            `
                DECLARE @start_date DATETIME = '${dateToday} 07:00:00';
                DECLARE @end_date DATETIME = '${dateTomorrow} 07:00:00';

                WITH [ordered_data] AS (
                    SELECT
                        [registered]
                        ,CASE
                            WHEN CONVERT(TIME, [registered]) BETWEEN '07:00:00' AND '18:59:59' THEN 'M'
                            ELSE 'N'
                        END AS [shift_mn]
                        ,[mc_no]
                        ,[process]
                        ,[prod_total]
                        ,LAG([prod_total]) OVER (
                            PARTITION BY [mc_no], 
                                        CASE 
                                            WHEN CONVERT(TIME, [registered]) BETWEEN '07:00:00' AND '18:59:59' THEN 'M'
                                            ELSE 'N'
                                        END 
                            ORDER BY [registered]
                        ) AS [prev_ok]
                        ,LEAD([prod_total]) OVER (
                            PARTITION BY [mc_no], 
                                        CASE 
                                            WHEN CONVERT(TIME, [registered]) BETWEEN '07:00:00' AND '18:59:59' THEN 'M'
                                            ELSE 'N'
                                        END 
                            ORDER BY [registered]
                        ) AS [next_ok]
                    FROM [nat_mc_gd_ir].[dbo].[DATA_PRODUCTION_GD]
                    WHERE [registered] BETWEEN @start_date AND @end_date
                ),
                [calculated] AS (
                    SELECT
                        [registered]
                        ,CASE 
                            WHEN DATEPART(HOUR, [registered]) < 7 THEN 
                                CONVERT(date, DATEADD(DAY, -1, [registered]))
                            ELSE 
                                CONVERT(date, [registered])
                        END AS [operation_day]
                        ,[shift_mn]
                        ,[process]
                        ,[mc_no]
                        ,[prev_ok]
                        ,[prod_total]
                        ,[next_ok]
                        ,CASE
                            WHEN [prev_ok] IS NULL AND [prod_total] > [next_ok] THEN 0
                            WHEN [prev_ok] IS NULL THEN -[prod_total]
                            WHEN [prod_total] > [next_ok] THEN [prod_total]
                            WHEN [next_ok] IS NULL THEN [prod_total]
                            ELSE 0
                        END AS [adjust_ok]
                    FROM [ordered_data]
                )

                SELECT
                    [operation_day]
                    ,'true' AS [is_operation_day]
                    ,UPPER([process]) AS [process]
                    ,UPPER(RIGHT([mc_no], 1)) AS [line_name]
                    ,UPPER([mc_no]) AS [machine_name]
                    ,0 AS [daily_target_production_qty]
                    ,SUM([adjust_ok]) AS [daily_actual_production_qty]
                    ,SUM(CASE WHEN [shift_mn] = 'M' OR [shift_mn] = 'A' THEN [adjust_ok] ELSE 0 END) AS [shift1_actual_production_qty]
                    ,0 AS [shift1_target_production_qty]
                    ,SUM(CASE WHEN [shift_mn] = 'N' OR [shift_mn] = 'B' THEN [adjust_ok] ELSE 0 END) AS [shift2_actual_production_qty]
                    ,0 AS [shift2_target_production_qty]
                    ,SUM(CASE WHEN [shift_mn] = 'C' THEN [adjust_ok] ELSE 0 END) AS [shift3_actual_production_qty]
                    ,0 AS [shift3_target_production_qty]
                FROM [calculated]
                GROUP BY
                    [operation_day]
                    ,[process]
                    ,[mc_no]

                ORDER BY [operation_day], [machine_name]
            `
        );
        if (response[1] > 0) {
            const mcData = response[0];

            for (let i = 0; i < mcData.length; i++) {
                const checkDataSql = await dbms.query(
                    `
                        SELECT
                            [operation_day]
                            ,[is_operation_day]
                            ,[process]
                            ,[line_name]
                            ,[machine_name]
                            ,[daily_target_production_qty]
                            ,[daily_actual_production_qty]
                            ,[shift1_actual_production_qty]
                            ,[shift1_target_production_qty]
                            ,[shift2_actual_production_qty]
                            ,[shift2_target_production_qty]
                            ,[shift3_actual_production_qty]
                            ,[shift3_target_production_qty]
                            ,[registered_at]
                        FROM [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_REPORT]
                        WHERE
                            [machine_name] = '${mcData[i].mc_no}'
                            AND [operation_day] = '${mcData[i].operation_day}'
                    `
                );
                if (checkDataSql[1] === 0) {
                    await dbms.query(
                        `
                            DELETE [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_REPORT]
                            WHERE
                                [machine_name] = '${mcData[i].machine_name}'
                                AND [operation_day] = '${mcData[i].operation_day}'
                        `
                    );
                    await dbms.query(
                        `
                            INSERT INTO [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_REPORT]
                            (
                                [operation_day]
                                ,[is_operation_day]
                                ,[process]
                                ,[line_name]
                                ,[machine_name]
                                ,[daily_target_production_qty]
                                ,[daily_actual_production_qty]
                                ,[shift1_actual_production_qty]
                                ,[shift1_target_production_qty]
                                ,[shift2_actual_production_qty]
                                ,[shift2_target_production_qty]
                                ,[shift3_actual_production_qty]
                                ,[shift3_target_production_qty]
                                ,[registered_at]
                            )
                            VALUES
                            (
                                '${mcData[i].operation_day}'
                                ,'${mcData[i].is_operation_day}'
                                ,'${mcData[i].process}'
                                ,'${mcData[i].line_name}'
                                ,'${mcData[i].machine_name}'
                                ,${mcData[i].daily_target_production_qty}
                                ,${mcData[i].daily_actual_production_qty}
                                ,${mcData[i].shift1_actual_production_qty}
                                ,${mcData[i].shift1_target_production_qty}
                                ,${mcData[i].shift2_actual_production_qty}
                                ,${mcData[i].shift2_target_production_qty}
                                ,${mcData[i].shift3_actual_production_qty}
                                ,${mcData[i].shift3_target_production_qty}
                                ,'${moment().format("YYYY-MM-DD HH:mm:ss")}'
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

router.post("/getDailyReport", async (req, res) => {
    let { dateQuery } = req.body;

    if (!dateQuery) {
        let hours = moment().format("HH");
        if (hours <= 7) {
            dateQuery = moment().subtract(1, "days").format("YYYY-MM-DD");
        } else {
            dateQuery = moment().format("YYYY-MM-DD");
        }
    }

    let dataDailyReport = await getDailyReport(dateQuery);

    res.json({
        success: true,
        message: "Update database summary finish",
        dataDailyReport,
    });
});

//                              ┌───────────── นาที (0)
//                              │ ┌─────────── ชั่วโมง (7 => 07:00)
//                              │ │ ┌───────── วันของเดือน (* => ทุกวัน)
//                              │ │ │ ┌─────── เดือน (* => ทุกเดือน)
//                              │ │ │ │ ┌───── วันของสัปดาห์ (* => ทุกวันในสัปดาห์)
let job = schedule.scheduleJob("0 7 * * *", async () => {
    let dateToday;
    let hours = moment().format("HH");
    if (hours <= 7) {
        dateToday = moment().subtract(1, "days").format("YYYY-MM-DD");
    } else {
        dateToday = moment().format("YYYY-MM-DD");
    }

    let dataDailyReport = await getDailyReport(dateToday);
    console.log("Running task at:", moment().format("YYYY-MM-DD HH:mm:ss"));
    console.log(dataDailyReport);
});

module.exports = router;
